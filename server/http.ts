import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getSession } from './auth';
import { appOrigin } from './config';
import { getPool, query } from '../db/client';
export class HttpError extends Error { constructor(public status: number, message: string, public access?: 'account' | 'company' | 'report') { super(message); } }
export class IdentityLockBusy extends HttpError {
  constructor(message:string) { super(409,message); }
}

export function sameOrigin(request: Request) {
  if (request.headers.get('origin') !== appOrigin() || request.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, 'Open Claim from its configured address and try again.');
}
export async function takeLimit(key: string, max: number, client?: PoolClient) {
  const hash = createHash('sha256').update(key).digest('hex');
  const result = await (client ?? getPool()).query(`INSERT INTO request_limits (key,count,expires_at) VALUES ($1,1,now()+interval '1 minute') ON CONFLICT (key) DO UPDATE SET count=CASE WHEN request_limits.expires_at < now() THEN 1 ELSE request_limits.count+1 END, expires_at=CASE WHEN request_limits.expires_at < now() THEN now()+interval '1 minute' ELSE request_limits.expires_at END RETURNING count`, [hash]);
  return Number(result.rows[0].count) <= max;
}
export async function limit(key: string, max = 60) {
  if (!await takeLimit(key, max)) throw new HttpError(429, 'Too many attempts. Try again in one minute.');
}
export async function assertLimitAvailable(key: string, max: number) {
  const hash = createHash('sha256').update(key).digest('hex');
  const result = await query('SELECT 1 FROM request_limits WHERE key=$1 AND expires_at>=now() AND count>=$2', [hash,max]);
  if (result.rowCount) throw new HttpError(429, 'Too many attempts. Try again in one minute.');
}
export async function identity(request: Request, beforeLookup?: (userId: string) => Promise<void>) {
  const session = await getSession(request,beforeLookup);
  if (!session) throw new HttpError(401, 'Sign in to Claim to continue.');
  return session;
}
export type Actor = { id: string; company_id: string; user_id: string; role: string; email: string; name: string };
export async function actor(request: Request, roles?: string[]): Promise<Actor> {
  const session = await identity(request);
  const company = request.headers.get('x-claim-company');
  if (!company || !/^[a-f\d-]{36}$/i.test(company)) throw new HttpError(400, 'Choose a company.');
  const result = await query('SELECT id,company_id,user_id,role FROM memberships WHERE company_id=$1 AND user_id=$2 AND active=true', [company, session.user.id]);
  if (!result.rowCount) throw new HttpError(403,'You do not have access to this company.', 'company');
  const member = { ...result.rows[0], email: session.user.email, name: session.user.name } as Actor;
  if (roles && !roles.includes(member.role)) throw new HttpError(403,'Your role does not allow this action.');
  if (request.method !== 'GET') { sameOrigin(request); await limit(`member:${member.id}`); }
  return member;
}
export async function boundedText(request: Request, max = 16000, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (Number(request.headers.get('content-length')) > max) throw new HttpError(413,'Request too large.');
  const reader = request.body?.getReader();
  if (!reader) return '';
  // Cancelling settles a pending read even if the underlying stream's cleanup
  // takes longer. The signal check below rejects any partially read body.
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = []; let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size+=value.byteLength;
      if (size>max) {cancel(); throw new HttpError(413,'Request too large.');}
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function jsonBody(request: Request, max = 16000): Promise<Record<string, unknown>> {
  const raw = await boundedText(request,max);
  try { const body = JSON.parse(raw); if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(); return body; } catch { throw new HttpError(400,'Enter valid form values.'); }
}
export function text(value: unknown, label: string, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400,`${label} is required (maximum ${max} characters).`);
  return value.trim();
}
export function uuid(value: unknown) { const id = text(value,'ID'); if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(id)) throw new HttpError(400,'Invalid ID.'); return id; }
export async function handle(work: () => Promise<Response>) {
  try { const response = await work(); response.headers.set('Cache-Control','no-store'); return response; }
  catch (error) {
    if (error instanceof HttpError) return Response.json({ error: error.message, access: error.access }, { status: error.status, headers: { 'Cache-Control':'no-store' } });
    const code = (error as { code?: string }).code;
    if (code === '23505') return Response.json({ error:'That record already exists.' }, { status:409 });
    return Response.json({ error: 'Claim could not complete this request. Check the service configuration and try again.' }, { status:503 });
  }
}
