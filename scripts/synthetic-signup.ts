import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POST as authPOST } from '../app/api/auth/[...all]/route';
import { getPool, query } from '../db/client';
import { unseal } from '../server/email';

export async function readEnrollmentLink(email:string,origin:string) {
  const {rows:[job]}=await query<{payload:string}>(`
    SELECT j.payload FROM auth_verification v
    JOIN delivery_jobs j ON j.event_key IN (
      'enrollment:'||v.identifier, 'enrollment-invite:'||v.identifier, 'enrollment-setup:'||v.identifier
    ) OR j.event_key LIKE 'enrollment-invite:'||v.identifier||':%'
      OR j.event_key LIKE 'enrollment:'||v.identifier||':%'
    WHERE v.value=$1 AND v.expires_at>now() AND j.payload<>''
    ORDER BY j.created_at DESC, j.id DESC LIMIT 1`,[email.trim().toLowerCase()]);
  assert.ok(job,'Enrollment email was not queued.');
  const message=unseal(job.payload);
  const url=new URL(message.text.split(' ').at(-1)!);
  assert.ok(url.origin===origin&&url.pathname==='/sign-up'&&url.searchParams.has('token'),'Enrollment mail did not contain a link on this Claim origin.');
  return url;
}

export async function completeSyntheticSignup(request:Request) {
  const {email,name,password}=await request.clone().json();
  assert.equal(typeof email,'string');
  const pending=await authPOST(request);
  assert.equal(pending.status,200);
  const url=await readEnrollmentLink(email,new URL(request.url).origin);
  return authPOST(new Request(new URL('/api/auth/complete-sign-up',request.url),{
    method:'POST',headers:request.headers,
    body:JSON.stringify({token:url.searchParams.get('token'),email,name,password}),
  }));
}

if (process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const email=process.argv[2];
  assert.ok(email,'Enter the development email you submitted on the signup page.');
  assert.ok(process.stdout.isTTY,'Open the development signup link from a local terminal.');
  const origin=new URL(process.env.BETTER_AUTH_URL??'');
  const database=new URL(process.env.DATABASE_URL??'');
  const loopback=new Set(['localhost','127.0.0.1','[::1]']);
  assert.ok(loopback.has(origin.hostname)&&loopback.has(database.hostname)&&
    database.pathname==='/claim_local'&&!database.search&&!database.hash,
    'Use the Claim development origin and local claim_local database.');
  try {
    process.stdout.write((await readEnrollmentLink(email,origin.origin)).href+'\n');
  } finally {
    await getPool().end();
  }
}
