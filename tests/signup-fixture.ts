import assert from 'node:assert/strict';
import { POST as authPOST } from '../app/api/auth/[...all]/route';
import { query } from '../db/client';
import { unseal } from '../server/email';

export async function completeFixtureSignup(request:Request) {
  const {email,name,password}=await request.clone().json();
  const pending=await authPOST(request);
  assert.equal(pending.status,200);
  const {rows}=await query<{payload:string}>("SELECT payload FROM delivery_jobs WHERE payload<>'' ORDER BY created_at DESC");
  for(const row of rows) {
    const message=unseal(row.payload);
    if(message.to!==email||!message.enrollmentIdentifier)continue;
    const url=new URL(message.text.split(' ').at(-1)!);
    return authPOST(new Request(new URL('/api/auth/complete-sign-up',request.url),{
      method:'POST',headers:request.headers,
      body:JSON.stringify({token:url.searchParams.get('token'),name,password}),
    }));
  }
  assert.fail('Enrollment email was not queued.');
}

export { completeFixtureSignup as POST };
