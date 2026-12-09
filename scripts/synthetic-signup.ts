import assert from 'node:assert/strict';
import { POST as authPOST } from '../app/api/auth/[...all]/route';
import { query } from '../db/client';
import { unseal } from '../server/email';

export async function completeSyntheticSignup(request:Request) {
  const {email,name,password}=await request.clone().json();
  assert.equal(typeof email,'string');
  const pending=await authPOST(request);
  assert.equal(pending.status,200);
  const {rows:[job]}=await query<{payload:string}>(`
    SELECT j.payload FROM auth_verification v
    JOIN delivery_jobs j ON j.event_key='enrollment:'||v.identifier
    WHERE v.value=$1 AND v.expires_at>now() AND j.payload<>''
    ORDER BY j.created_at DESC, j.id DESC LIMIT 1`,[email.trim().toLowerCase()]);
  assert.ok(job,'Enrollment email was not queued.');
  const message=unseal(job.payload);
  const url=new URL(message.text.split(' ').at(-1)!);
  return authPOST(new Request(new URL('/api/auth/complete-sign-up',request.url),{
    method:'POST',headers:request.headers,
    body:JSON.stringify({token:url.searchParams.get('token'),name,password}),
  }));
}
