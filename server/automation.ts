// Adapted from the named team_esignature automation, delivery schema and tick route.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './transaction';
import { unseal, type Message } from './email';
import { renderEmail } from './email-template';
import { HttpError } from './http';
import { runOcrJobs } from './ocr';
import { queueEmail } from './email';
import { appOrigin } from './config';
type Delivery = { status: string; detail: string; providerId?: string };
export function emailKindForEvent(message: Message, eventKey: string) {
  if (message.verification) return 'verification';
  if (message.resetIdentifier || eventKey.startsWith('reset:') || message.subject.startsWith('Reset')) return 'reset';
  if (eventKey.startsWith('invitation:')) return 'invitation';
  if (eventKey.startsWith('report-due:')) return 'reminder';
  if (eventKey.startsWith('report-comment:')) return 'comment';
  if (eventKey.startsWith('approval:')) return message.text.includes('finance review') ? 'finance_review' : 'manager_review';
  if (eventKey.startsWith('decision:')) {
    if (/approved/i.test(message.subject)) return 'approved';
    if (/changes (?:were )?requested/i.test(message.subject)) return 'changes_requested';
    return message.text.includes('finance review') ? 'finance_review' : 'manager_review';
  }
  // Older queued report messages may have hashed event keys; their copy still identifies the event.
  if (/due date reminder/i.test(message.subject)) return 'reminder';
  if (/comment on/i.test(message.subject)) return 'comment';
  if (/approved/i.test(message.subject)) return 'approved';
  if (/changes requested/i.test(message.subject)) return 'changes_requested';
  if (/finance review/i.test(message.subject + message.text)) return 'finance_review';
  if (/ready for review|manager review/i.test(message.subject + message.text)) return 'manager_review';
  return 'report_update';
}
export async function providerSend(message: Message, eventKey: string, transport: typeof fetch = fetch, company?: string): Promise<Delivery> {
  if (message.to.toLowerCase().endsWith('.test')) return { status:'qa_blocked', detail:'Not sent: synthetic .test recipient' };
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return { status:'not_configured', detail:'Not delivered: provider not configured' };
  if (process.env.EMAIL_DISPATCH_ENABLED !== '1' || process.env.NODE_ENV !== 'production') return { status:'disabled', detail:'Not delivered: dispatch disabled' };
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(process.env.EMAIL_FROM)) return {status:'not_configured',detail:'Configure a valid sender email'};
  const rendered = renderEmail({...message,kind:emailKindForEvent(message,eventKey),company});
  try {
    const response = await transport('https://api.resend.com/emails', { method:'POST', redirect:'error', signal:AbortSignal.timeout(10000), headers:{ authorization:`Bearer ${process.env.RESEND_API_KEY}`, 'content-type':'application/json', 'Idempotency-Key':createHash('sha256').update(eventKey).digest('hex') }, body:JSON.stringify({from:`Claim <${process.env.EMAIL_FROM}>`,to:[message.to],subject:message.subject,...rendered}) });
    if (response.ok) { const data = await response.json() as {id?:unknown}; return typeof data.id === 'string' && data.id ? {status:'provider_accepted',detail:'Accepted by provider; inbox delivery unverified',providerId:data.id} : {status:'uncertain',detail:'Provider response missing identifier; reconcile before resend'}; }
    return {status:response.status === 429 || response.status >= 500 ? 'retry':'failed',detail:`Provider HTTP ${response.status}`};
  } catch { return {status:'uncertain',detail:'Provider outcome unknown; reconcile before resend'}; }
}
async function attempt(client: PoolClient, id: string, result: Delivery) {
  await client.query('INSERT INTO delivery_attempts (id,job_id,status,detail) VALUES ($1,$2,$3,$4)',[randomUUID(),id,result.status,result.detail]);
}
export function authenticateTick(request: Request) {
  const secret = process.env.JOB_TICK_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503,'Configure JOB_TICK_SECRET with at least 32 characters.');
  const actual = Buffer.from(request.headers.get('authorization') ?? ''), expected = Buffer.from(`Bearer ${secret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) throw new HttpError(401,'Scheduler authentication failed.');
}
export async function retryDelivery(client: PoolClient, id: string, companyId: string) {
  // Uncertain/accepted/blocked jobs can never be manually resent. Attempts never reset.
  return (await client.query("UPDATE delivery_jobs SET status='retry',next_at=now() WHERE id=$1 AND company_id=$2 AND status IN ('failed','not_configured') AND attempts<5 RETURNING id",[id,companyId])).rowCount;
}
export async function runJobs(transport?: typeof fetch) {
  await transaction(async client => {
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('claim-durable-tick')) AS locked");
    if (!lock.rows[0].locked) return;
    const stale = await client.query("UPDATE delivery_jobs SET status='uncertain',last_error='Worker interrupted; reconcile with provider before resend' WHERE status='processing' AND next_at<now() RETURNING id");
    for (const row of stale.rows) await attempt(client,row.id,{status:'uncertain',detail:'Worker interrupted; reconcile before resend'});
  });
  let processed = 0;
  for (let i=0;i<20;i++) {
    // This transaction commits the claim before any network operation.
    const job = await transaction(async client => (await client.query("UPDATE delivery_jobs SET status='processing',next_at=now()+interval '10 minutes' WHERE id=(SELECT id FROM delivery_jobs WHERE status IN ('pending','retry','not_configured','disabled') AND attempts<5 AND next_at<=now() ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *, (SELECT name FROM companies WHERE id=delivery_jobs.company_id) AS company_name")).rows[0]);
    if (!job) break;
    try {
      const message = unseal(job.payload);
      let result: Delivery;
      // Invitation jobs are linked to immutable IDs and revalidated before dispatch.
      if (message.accountId) {
        const valid = await transaction(async c => {
          const user = (await c.query('SELECT email,email_verified FROM auth_user WHERE id=$1',[message.accountId])).rows[0];
          if (!user || user.email.toLowerCase() !== message.to.toLowerCase() || !message.expiresAt || message.expiresAt<=Date.now() || (message.verification && user.email_verified)) return false;
          if (message.resetIdentifier) return Boolean((await c.query('SELECT id FROM auth_verification WHERE identifier=$1 AND value=$2 AND expires_at>now()',[message.resetIdentifier,message.accountId])).rowCount);
          return true;
        });
        result = valid ? await providerSend(message,job.event_key,transport,job.company_name) : {status:'cancelled',detail:'Account link is no longer eligible'};
      } else if (job.event_key.startsWith('invitation:')) {
        const valid = await transaction(async c => (await c.query("SELECT i.id FROM invitations i JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by WHERE i.id=$1 AND i.company_id=$2 AND i.email=$3 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now() AND m.active AND m.role='admin'",[job.event_key.slice(11),job.company_id,message.to])).rowCount);
        result = valid ? await providerSend(message,job.event_key,transport,job.company_name) : {status:'cancelled',detail:'Invitation is no longer eligible'};
      } else result = await providerSend(message,job.event_key,transport,job.company_name);
      const increment = ['retry','failed','uncertain','provider_accepted'].includes(result.status) ? 1:0;
      if (result.status === 'retry' && job.attempts >= 4) result.status = 'failed';
      await transaction(async client => {
        await client.query("UPDATE delivery_jobs SET status=$2,last_error=$3,provider_id=$4,attempts=attempts+$5,next_at=now()+least(power(2,attempts+1)*60,86400)*interval '1 second' WHERE id=$1",[job.id,result.status,result.detail,result.providerId ?? null,increment]);
        await attempt(client,job.id,result);
      });
      processed++;
    } catch {
      await transaction(async client => {
        await client.query("UPDATE delivery_jobs SET status='uncertain',last_error='Delivery could not be finalized; reconcile before resend' WHERE id=$1",[job.id]);
        await attempt(client,job.id,{status:'uncertain',detail:'Delivery interrupted or encrypted payload unavailable'});
      });
    }
  }
  return {processed};
}

export async function runTick() {
  const delivery=await runJobs();
  const due=await transaction(async client=>{
    if(!(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('claim-due-reminders')) AS locked")).rows[0].locked)return {queued:0};
    const reports=(await client.query("SELECT r.id,r.company_id,r.owner_id,r.title,r.due_date::text,CASE WHEN r.due_date-current_date>=2 THEN 7 WHEN r.due_date-current_date=1 THEN 1 WHEN r.due_date-current_date=0 THEN 0 ELSE -7*((current_date-r.due_date+6)/7) END AS threshold_days,r.due_date-current_date AS days_until FROM expense_reports r JOIN companies c ON c.id=r.company_id AND c.restored_from IS NULL WHERE r.state IN ('submitted','manager_review','finance_review','changes_requested') AND r.due_date<=current_date+7 AND NOT EXISTS (SELECT 1 FROM report_due_reminders d WHERE d.company_id=r.company_id AND d.report_id=r.id AND d.due_date=r.due_date AND d.reminder_days=CASE WHEN r.due_date-current_date>=2 THEN 7 WHEN r.due_date-current_date=1 THEN 1 WHEN r.due_date-current_date=0 THEN 0 ELSE -7*((current_date-r.due_date+6)/7) END) ORDER BY r.due_date,r.id LIMIT 200")).rows;
    let queued=0;
    for(const report of reports){
      const days=Number(report.days_until),threshold=Number(report.threshold_days);
      const inserted=await client.query('INSERT INTO report_due_reminders(company_id,report_id,due_date,reminder_days) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING report_id',[report.company_id,report.id,report.due_date,threshold]);if(!inserted.rowCount)continue;
      const recipients=(await client.query("SELECT DISTINCT u.email FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND m.active AND (m.id=$2 OR m.id IN (SELECT approver_id FROM report_approvals WHERE company_id=$1 AND report_id=$3 AND decision='pending'))",[report.company_id,report.owner_id,report.id])).rows;
      const label=days<0?`${Math.abs(days)} days overdue`:days===0?'due today':`due in ${days} days`;
      for(const recipient of recipients){const email=String(recipient.email);await queueEmail({to:email,subject:`Claim report due date reminder · ${report.title}`,text:`Your Claim report “${report.title}” is ${label}. Sign in to review it: ${appOrigin()}/claims?id=${encodeURIComponent(String(report.id))}`},`report-due:${report.id}:${report.due_date}:${threshold}:${email}`,client,report.company_id);queued++;}
    }
    return {queued};
  });
  const ocr=await runOcrJobs();
  return {...delivery,...due,...ocr};
}
