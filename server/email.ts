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
export const isSyntheticTestRecipient = (address: string) => address.toLowerCase().endsWith('.test');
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
