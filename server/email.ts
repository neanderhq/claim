import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction, connection } from './transaction';
import { appOrigin } from './config';
export type Message = {
  to: string; subject: string; text: string; accountId?: string; expiresAt?: number;
  resetIdentifier?: string; verification?: boolean; enrollmentIdentifier?: string;
  enrollmentInvitationId?: string; templateOrigin?: string;
  report?: { id: string; recipientId: string; approvalId?: string; role?: 'finance' };
};
function key() {
  const value = process.env.EMAIL_OUTBOX_KEY;
  if (!value || value.length < 32) throw new Error('EMAIL_OUTBOX_KEY must contain at least 32 characters');
  return createHash('sha256').update(value).digest();
}
function encrypt(value: Message | string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');
}
function decrypt(value: string) {
  const data = Buffer.from(value,'base64'), cipher = createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
  cipher.setAuthTag(data.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString());
}
export const seal = (message: Message) => encrypt(message);
export const unseal = (value: string): Message => decrypt(value);
export const sealRequest = (body: string) => encrypt(body);
export const unsealRequest = (value: string): string => decrypt(value);

const approvalNoticeLimit = 100;
const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const financeNoticePattern = `^decision:(${uuidPattern}):([1-9][0-9]{0,8}):manager:(${uuidPattern})$`;
export const financeNoticeKey = new RegExp(financeNoticePattern, 'i');
export const financeNoticePrefix = (reportId: string, revision: number) => `decision:${reportId}:${revision}:manager:`;
export const isApprovalNotice = `(event_key LIKE 'approval:%' OR event_key ~* '${financeNoticePattern}')`;
export const approvalNoticeRetired = 'The report approval was superseded before this notice was sent';
export const unsentApprovalNotice = `status IN ('pending','retry','processing','not_configured','disabled','failed')
  AND provider_id IS NULL AND COALESCE(managed_phase='prepared',attempts=0)`;
export const currentApprovalNotice = `(EXISTS (
  SELECT 1 FROM report_approvals ap
  JOIN expense_reports r ON r.company_id=ap.company_id AND r.id=ap.report_id AND r.revision=ap.revision
  WHERE ap.company_id=delivery_jobs.company_id
    AND ap.id=substring(delivery_jobs.event_key from '^approval:(${uuidPattern})$')::uuid
    AND ap.decision='pending'
    AND ((ap.stage='manager' AND r.state IN ('submitted','manager_review'))
      OR (ap.stage='finance' AND r.state='finance_review'))
) OR EXISTS (
  SELECT 1 FROM expense_reports r
  JOIN memberships m ON m.company_id=r.company_id
    AND m.id=substring(lower(delivery_jobs.event_key) from ':(${uuidPattern})$')::uuid
  WHERE r.company_id=delivery_jobs.company_id
    AND r.id=substring(lower(delivery_jobs.event_key) from '${financeNoticePattern}')::uuid
    AND r.revision::text=split_part(delivery_jobs.event_key,':',3)
    AND r.state='finance_review' AND m.active AND m.role='finance'
))`;
export const obsoleteApprovalNotice = `${isApprovalNotice} AND (${unsentApprovalNotice})
  AND NOT (${currentApprovalNotice})`;
// Reconcile for 48 hours from the first attempt that might have reached the gateway.
export const overdueApprovalReceipt = `${isApprovalNotice}
  AND COALESCE(managed_phase IN ('unknown','receipted'),false)
  AND approval_receipt_started_at IS NOT NULL
  AND approval_receipt_started_at <= now() - interval '48 hours'`;

// Admission and administrative retries hold the company row lock.
export async function remainingApprovalNoticeCapacity(client: PoolClient, companyId: string) {
  const {rows:[usage]} = await client.query<{ outstanding:number }>(`
    SELECT count(*)::int AS outstanding FROM (
      SELECT 1 FROM delivery_jobs
      WHERE company_id=$1 AND ${isApprovalNotice} AND (
        status IN ('pending','retry','processing','not_configured','disabled','queued')
        OR (status='uncertain' AND managed_phase IN ('unknown','receipted'))
      )
      AND NOT (${obsoleteApprovalNotice})
      AND NOT (${overdueApprovalReceipt})
      LIMIT $2
    ) notices
  `,[companyId,approvalNoticeLimit]);
  return approvalNoticeLimit-usage.outstanding;
}

export async function queueApprovalNotice(
  client: PoolClient, companyId: string,
  message: Omit<Message,'templateOrigin'|'report'> & {report: NonNullable<Message['report']> & {approvalId:string}},
) {
  // Reports stay in the in-app review queue when the email backlog is full.
  if (await remainingApprovalNoticeCapacity(client,companyId)) {
    await queueEmail(message,`approval:${message.report.approvalId}`,client,companyId);
  }
}

export async function retireApprovalNotices(
  client: PoolClient, companyId: string, approvalIds: string[], financePrefix?: string,
) {
  if (!approvalIds.length && !financePrefix) return;
  await client.query(`
    UPDATE delivery_jobs SET status='cancelled',next_at='infinity',last_error=$3
    WHERE company_id=$1 AND (event_key=ANY($2) OR event_key LIKE $4) AND (${unsentApprovalNotice})
  `,[companyId,approvalIds.map(id=>`approval:${id}`),approvalNoticeRetired,financePrefix ? `${financePrefix}%` : null]);
}

// Adapted from team_esignature/server/automation.ts; private links stay encrypted.
export async function queueEmail(message: Omit<Message, 'templateOrigin'>, eventKey = createHash('sha256').update(JSON.stringify(message)).digest('hex'), client?: PoolClient, companyId?: string) {
  // The origin also marks the new template. Older encrypted jobs keep their original
  // rendering so Resend retries can replay the same body under the existing key.
  const enqueue = async (c: PoolClient) => { await c.query('INSERT INTO delivery_jobs (id,company_id,event_key,payload) VALUES ($1,$2,$3,$4) ON CONFLICT (event_key) DO NOTHING',[randomUUID(),companyId ?? null,eventKey,seal({...message, templateOrigin:appOrigin()})]); };
  const current = client ?? connection.getStore();
  const isolated = async (c: PoolClient, work: (c: PoolClient) => Promise<void>) => {
    await c.query('SAVEPOINT email_queue');
    try { await work(c); await c.query('RELEASE SAVEPOINT email_queue'); }
    catch (error) { await c.query('ROLLBACK TO SAVEPOINT email_queue'); await c.query('RELEASE SAVEPOINT email_queue'); throw error; }
  };
  try {
    if (current) await isolated(current,enqueue); else await transaction(enqueue);
    return true;
  }
  catch (error) {
    console.error('Claim email could not be queued', error);
    const recordFailure = async (c: PoolClient) => { await c.query("INSERT INTO delivery_jobs (id,company_id,event_key,payload,status,last_error) VALUES ($1,$2,$3,'','failed',$4) ON CONFLICT (event_key) DO NOTHING",[randomUUID(),companyId ?? null,eventKey,error instanceof Error ? error.message : 'Email queue failed']); };
    try { if (current) await isolated(current,recordFailure); else await transaction(recordFailure); }
    catch (recordError) { console.error('Claim email failure could not be recorded',recordError); }
    return false;
  }
}
