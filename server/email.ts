import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction, connection, transactionState } from './transaction';
export type Message = { to: string; subject: string; text: string; accountId?: string; expiresAt?: number; resetIdentifier?: string; verification?: boolean };
function key() {
  const value = process.env.EMAIL_OUTBOX_KEY;
  if (!value || !/^[a-f\d]{64}$/i.test(value)) throw new Error('EMAIL_OUTBOX_KEY must be 32 bytes encoded as hex');
  return Buffer.from(value, 'hex');
}
export function seal(message: Message) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(message),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');
}
export function unseal(value: string): Message {
  const data = Buffer.from(value,'base64'), cipher = createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
  cipher.setAuthTag(data.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString());
}
// Adapted from team_esignature/server/automation.ts; private links stay encrypted.
export async function queueEmail(message: Message, eventKey = createHash('sha256').update(JSON.stringify(message)).digest('hex'), client?: PoolClient, companyId?: string) {
  const enqueue = async (c: PoolClient) => { await c.query('INSERT INTO delivery_jobs (id,company_id,event_key,payload) VALUES ($1,$2,$3,$4) ON CONFLICT (event_key) DO NOTHING',[randomUUID(),companyId ?? null,eventKey,seal(message)]); };
  const current = client ?? connection.getStore();
  try { if (current) await enqueue(current); else await transaction(enqueue); }
  catch (error) { const state=transactionState.getStore(); if (state) state.deliveryFailed=true; throw error; }
}
