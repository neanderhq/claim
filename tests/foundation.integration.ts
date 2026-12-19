import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import crypto, { createHash, createHmac, randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { hashPassword } from 'better-auth/crypto';
import { GoogleAuth, IdTokenClient } from 'google-auth-library';
import { getPasswordEnrollmentPool, getPasswordMutationPool, getPasswordResetPool, getPool, query } from '../db/client';
import { GET as authGET, POST as authPOST } from '../app/api/auth/[...all]/route';
import { GET as me } from '../app/api/me/route';
import { POST as setup } from '../app/api/setup/route';
import { GET as settings, POST as update } from '../app/api/settings/route';
import { POST as accept } from '../app/api/invitations/accept/route';
import { GET as claims, POST as createClaim } from '../app/api/claims/route';
import { POST as exportClaims } from '../app/api/export/route';
import { POST as importEmployees } from '../app/api/import/route';
import { POST as tick } from '../app/api/jobs/tick/route';
import { tickToken } from '../server/scheduling';
import { seal, unseal, queueEmail, sealRequest } from '../server/email';
import { runJobs, runTick, runManagedTick, authenticateTick, retryDelivery } from '../server/automation';
import { eligibleVersionedAccountLink } from '../server/auth';
import { HttpError } from '../server/http';
import { transaction } from '../server/transaction';
import { nativeUser, tenantAuth } from '../server/managed-auth';
import { TenantPasswordEnrollmentNotStarted } from '../server/tenant-password-enrollment';
import { startAwsFixture } from '../scripts/test-native-aws.mjs';
import { readEnrollmentLink } from '../scripts/synthetic-signup';
const origin='http://127.0.0.1:3000', password='Initial-password-12345';
const preparedTestDelivery = () => sealRequest(JSON.stringify({ to: ['queued@example.test'], subject: 'Queue fixture', text: 'Fictional queue notice' }));
function request(path:string, body?:unknown, cookie='',company='',extra:Record<string,string>={}) { return new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{cookie}:{}),...(company?{'x-claim-company':company}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})}); }
function cookies(response:Response) {return response.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');}
async function auth(path:string,body?:unknown,cookie='') {return (body===undefined?authGET:authPOST)(request('/api/auth/'+path,body,cookie));}
async function signup(email:string) {
  const pending=await auth('sign-up/email',{email});
  assert.equal(pending.status,200);
  const response=await auth('complete-sign-up',{token:await enrollmentToken(email),email,name:email.split('@')[0],password});
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
  return cookies(response);
}
async function signin(email:string,pass=password) {const response=await auth('sign-in/email',{email,password:pass});assert.equal(response.status,200,JSON.stringify(await response.clone().json()));return cookies(response);}
async function createCompany(cookie:string,name:string) {
  const session=await (await me(request('/api/me',undefined,cookie))).json();
  const companyId=randomUUID();
  await transaction(async client=>{
    const {rows:[user]}=await client.query('SELECT id FROM auth_user WHERE email=$1',[session.user.email]);
    await client.query(`INSERT INTO companies (id,name,currency) VALUES ($1,$2,'EUR')`,[companyId,name]);
    await client.query('INSERT INTO company_policy (company_id,receipt_threshold_minor) VALUES ($1,1000)',[companyId]);
    await client.query(`INSERT INTO memberships (id,company_id,user_id,role) VALUES ($1,$2,$3,'admin')`,[randomUUID(),companyId,user.id]);
  });
  return companyId;
}
let fixturePublisher: string | undefined;
const publisher = createServer((request,response)=>{
  if (request.method!=='POST'||request.url!=='/cloud/auth/first-publisher') { response.writeHead(404).end(); return; }
  response.writeHead(fixturePublisher?200:409,{'Content-Type':'application/json'}).end(JSON.stringify({email:fixturePublisher}));
});
const publisherSignup=(email:string)=>{
  fixturePublisher=email;
  return auth('sign-up/email',{email,callbackURL:'/setup'});
};
async function snapshot(cookie:string,company:string) {const response=await settings(request('/api/settings',undefined,cookie,company));assert.equal(response.status,200);return response.json();}
async function mutate(cookie:string,company:string,body:unknown,status=200) {const response=await update(request('/api/settings',body,cookie,company));assert.equal(response.status,status,JSON.stringify(await response.clone().json()));return response;}
async function queued(to:string,subject:string) {const rows=await query("SELECT payload AS encrypted_message FROM delivery_jobs WHERE payload<>'' ORDER BY created_at DESC");for(const row of rows.rows) {const message=unseal(String(row.encrypted_message));if(message.to===to&&message.subject.includes(subject))return message;}throw new Error('Durable email not queued');}
async function requestReset(email:string) {
  assert.equal((await auth('request-password-reset',{email,redirectTo:origin+'/reset-password'})).status,200);
  const message=await queued(email,'Reset');
  const token=new URL(message.text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(token);
  assert.ok(message.resetIdentifier);
  return {token,identifier:message.resetIdentifier};
}
async function enrollmentToken(email:string) {
  const mail=await queued(email,'Verify');
  const url=new URL(mail.text.split(' ').at(-1)!);
  assert.equal(url.pathname,'/sign-up');
  return url.searchParams.get('token');
}
before(async()=>{
  publisher.listen(0,'127.0.0.1');
  await once(publisher,'listening');
  const address=publisher.address();
  assert.ok(address && typeof address === 'object');
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL=`http://127.0.0.1:${address.port}/cloud/auth/first-publisher`;
});
after(async()=>{publisher.close();await getPool().end();});
beforeEach(async()=>{
  // Each case starts in a fresh admission window while keeping its existing fixture accounts.
  await query(`UPDATE delivery_jobs SET created_at=created_at-interval '1 hour'
    WHERE starts_with(event_key,'enrollment:') AND created_at>now()-interval '1 hour'`);
});
test('workspace distinguishes missing account configuration from anonymous access',async()=>{
  for (const key of ['DATABASE_URL','BETTER_AUTH_URL','NEANDER_AUTH_PROJECT_ID','NEANDER_AUTH_TENANT_ID','NEANDER_AUTH_API_KEY'] as const) {
    const saved=process.env[key];
    try {
      process.env[key]='';
      const response=await me(request('/api/me'));
      assert.equal(response.status,503);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.match((await response.json()).error,/Claim account services are not configured yet/);
    } finally { if(saved===undefined) delete process.env[key]; else process.env[key]=saved; }
  }
  const response=await me(request('/api/me'));
  assert.equal(response.status,401);
  assert.equal((await response.json()).error,'Sign in to Claim to continue.');
});
test('auth rate limits use canonical action buckets and prune expired rows', async () => {
  assert.equal((await auth('unknown', {})).status, 404);
  assert.equal((await query('SELECT key FROM request_limits')).rowCount, 0);

  const hash = (key: string) => createHash('sha256').update(key).digest('hex');
  const signIn = 'auth:/api/auth/sign-in/email';
  const reset = 'auth:/api/auth/request-password-reset';
  assert.equal((await auth('sign-in/email', { email: ' Invalid ' })).status, 400);
  assert.equal((await auth('sign-in/email?source=test', { email: 'invalid' })).status, 400);
  assert.equal((await auth('request-password-reset', { email: 'invalid' })).status, 400);

  const expiredKeys = [hash(signIn), hash(`${signIn}:invalid`)];
  const activeKeys = [hash(reset), hash(`${reset}:invalid`)];
  const counts = async () => new Map((await query<{key: string; count: number}>(
    'SELECT key, count FROM request_limits',
  )).rows.map(({ key, count }) => [key, count]));
  assert.deepEqual(await counts(), new Map([
    ...expiredKeys.map(key => [key, 2] as const),
    ...activeKeys.map(key => [key, 1] as const),
  ]));

  await query("UPDATE request_limits SET expires_at = now() - interval '1 minute' WHERE key = ANY($1)", [expiredKeys]);
  await runTick();
  assert.deepEqual(await counts(), new Map(activeKeys.map(key => [key, 1])));

  await query(`
    INSERT INTO request_limits (key, count, expires_at)
    SELECT lpad(to_hex(n), 64, '0'), 1, now() - interval '1 minute'
    FROM generate_series(1, 4097) AS fixture(n)
  `);
  const publisherUrl = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  delete process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  try {
    await runManagedTick();
    const remaining = await counts();
    for (const key of activeKeys) assert.equal(remaining.get(key), 1);
    assert.equal(remaining.size, activeKeys.length + 1);
    assert.equal((await query('SELECT key FROM request_limits WHERE expires_at < now()')).rowCount, 1);

    await runManagedTick();
    assert.deepEqual(await counts(), new Map(activeKeys.map(key => [key, 1])));
  } finally {
    if (publisherUrl !== undefined) process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = publisherUrl;
  }
});
test('empty-install migrations, real authentication, company administration and isolation',async()=>{
  assert.equal((await query('SELECT count(*)::int AS n FROM claim_migrations')).rows[0].n,2);
  assert.equal((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n,0);
  const adminEmail='admin@example.test', outsiderEmail='outsider@example.test';
  const adminCookie=await signup(adminEmail),otherCookie=await signup(outsiderEmail);
  assert.equal((await me(request('/api/me'))).status,401);
  const companyForm={name:'Company A',currency:'EUR'};
  assert.equal((await setup(request('/api/setup',{},adminCookie,'',{Origin:'https://attacker.test'}))).status,403);
  assert.equal((await setup(request('/api/setup',companyForm,adminCookie))).status,409);
  fixturePublisher=adminEmail;
  assert.equal((await setup(request('/api/setup',companyForm,otherCookie))).status,403);
  const native=await nativeUser(adminEmail);
  assert.ok(native);
  await tenantAuth().updateUser(native.uid,{emailVerified:false});
  assert.equal((await setup(request('/api/setup',companyForm,adminCookie))).status,403);
  await tenantAuth().updateUser(native.uid,{emailVerified:true});
  const competing=await Promise.all([setup(request('/api/setup',companyForm,adminCookie)),setup(request('/api/setup',companyForm,adminCookie))]);
  assert.deepEqual(competing.map(response=>response.status).sort(),[201,409]);
  const companyA=(await competing.find(response=>response.status===201)!.json()).companyId as string;
  assert.equal((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n,1);
  await query('DELETE FROM request_limits WHERE key=$1',[createHash('sha256').update('company-bootstrap').digest('hex')]);
  assert.equal((await setup(request('/api/setup',companyForm,adminCookie))).status,409);
  const companyB=await createCompany(otherCookie,'Company B');
  const a=await snapshot(adminCookie,companyA),b=await snapshot(otherCookie,companyB);
  assert.equal(a.people.length,1);assert.equal(b.people.length,1);
  assert.equal((await settings(request('/api/settings',undefined,adminCookie,companyB,{'x-claim-role':'admin'}))).status,403);
  await mutate(adminCookie,companyA,{action:'member',id:a.people[0].id,role:'employee',active:true,version:1},409);
  await mutate(adminCookie,companyA,{action:'member',id:a.people[0].id,role:'admin',active:false,version:1},409);
  await mutate(adminCookie,companyA,{action:'member',id:b.people[0].id,role:'employee',active:true,version:1},404);
  await mutate(adminCookie,companyA,{action:'category',name:'Travel'});
  await mutate(adminCookie,companyA,{action:'costCenter',name:'Operations'});
  await mutate(adminCookie,companyA,{action:'team',name:'Field'});
  await mutate(otherCookie,companyB,{action:'team',name:'Private team'});
  const first=await snapshot(adminCookie,companyA),second=await snapshot(otherCookie,companyB);
  await mutate(adminCookie,companyA,{action:'team',id:second.teams[0].id,name:'Stolen',active:false},404);
  await mutate(adminCookie,companyA,{action:'assignment',teamId:second.teams[0].id,memberId:first.people[0].id,manager:true},404);
  await mutate(adminCookie,companyA,{action:'assignment',teamId:first.teams[0].id,memberId:second.people[0].id,manager:true},404);
  await mutate(adminCookie,companyA,{action:'assignment',teamId:first.teams[0].id,memberId:first.people[0].id,manager:true});
  await mutate(adminCookie,companyA,{action:'policy',name:'Company A updated',currency:'JPY',receiptThresholdMinor:'1500',version:1});
  await mutate(adminCookie,companyA,{action:'policy',name:'Stale',currency:'EUR',receiptThresholdMinor:'0',version:1},409);
  await mutate(adminCookie,companyA,{action:'policy',name:'Invalid',currency:'BAD',receiptThresholdMinor:'0',version:2},400);
  const employeeEmail='employee@example.test',employeeCookie=await signup(employeeEmail);
  await mutate(adminCookie,companyA,{action:'invite',email:employeeEmail,role:'employee',teamId:first.teams[0].id});
  const inviteMail=await queued(employeeEmail,'invitation'),token=new URL(inviteMail.text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(token);
  const stored=(await query('SELECT token_hash FROM invitations WHERE email=$1',[employeeEmail])).rows[0].token_hash;
  assert.equal(stored,createHash('sha256').update(token).digest('hex'));assert.notEqual(stored,token);
  await transaction(async client=>{
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyA]);
    const wrongEmail=await Promise.race([
      accept(request('/api/invitations/accept',{token},otherCookie)),
      delay(1000,undefined,{ref:false}).then(()=>assert.fail('Wrong-email invitation waited for the workspace lock')),
    ]);
    assert.equal(wrongEmail.status,400);
  });
  assert.equal((await accept(request('/api/invitations/accept',{token},employeeCookie))).status,200);
  assert.equal((await me(request('/api/me',undefined,employeeCookie))).status,200);
  assert.equal((await (await auth('get-session',undefined,employeeCookie)).json()).user.emailVerified,true);
  assert.equal((await accept(request('/api/invitations/accept',{token},employeeCookie))).status,400);
  const joined=await snapshot(adminCookie,companyA);
  const employeeMemberships=joined.people.filter((p:{email:string})=>p.email===employeeEmail);
  assert.equal(employeeMemberships.length,1);
  assert.equal(employeeMemberships[0].role,'employee');
  assert.deepEqual(joined.assignments.filter((a:{member_id:string})=>a.member_id===employeeMemberships[0].id),
    [{team_id:first.teams[0].id,member_id:employeeMemberships[0].id,manager:false}]);
  await mutate(adminCookie,companyA,{action:'invite',email:outsiderEmail,role:'finance'});
  let outsiderToken=new URL((await queued(outsiderEmail,'invitation')).text.split(' ').at(-1)!).searchParams.get('token');
  await query("UPDATE invitations SET expires_at=now()-interval '1 minute' WHERE email=$1",[outsiderEmail]);
  assert.equal((await accept(request('/api/invitations/accept',{token:outsiderToken},otherCookie))).status,400);
  await mutate(adminCookie,companyA,{action:'invite',email:outsiderEmail,role:'manager'});
  outsiderToken=new URL((await queued(outsiderEmail,'invitation')).text.split(' ').at(-1)!).searchParams.get('token');
  const openInvite=(await snapshot(adminCookie,companyA)).invitations.find((i:{email:string;revoked_at:string|null})=>i.email===outsiderEmail&&!i.revoked_at);
  await mutate(adminCookie,companyA,{action:'revokeInvitation',id:openInvite.id});
  assert.equal((await accept(request('/api/invitations/accept',{token:outsiderToken},otherCookie))).status,400);
  const employeeSettings=await snapshot(employeeCookie,companyA);assert.equal(employeeSettings.role,'employee');assert.equal(employeeSettings.people,undefined);
  await mutate(employeeCookie,companyA,{action:'category',name:'Unauthorized'},403);
  assert.equal((await settings(request('/api/settings',undefined,employeeCookie,companyB))).status,403);
  const crossLink=await getPool().connect();
  try { await assert.rejects(crossLink.query('INSERT INTO team_members (company_id,team_id,member_id) VALUES ($1,$2,$3)',[companyA,second.teams[0].id,first.people[0].id]),(e:{code?:string})=>e.code==='23503'); } finally {crossLink.release();}
  const report={companyId:companyB,employeeId:second.people[0].id,role:'admin',rows:[{secret:'stolen'}]};
  assert.equal((await createClaim(request('/api/claims',report,'',companyB,{'x-claim-role':'admin'}))).status,401);
  assert.equal((await claims(request('/api/claims',undefined,employeeCookie,companyB))).status,403);
  assert.equal((await createClaim(request('/api/claims',report,employeeCookie,companyA))).status,400);
  assert.equal((await exportClaims(request('/api/export',report,employeeCookie,companyA,{'x-claim-role':'finance'}))).status,403);
  const noAdminExports=await exportClaims(request('/api/export',report,adminCookie,companyA));assert.equal(noAdminExports.status,409);assert.equal((await noAdminExports.json()).error,'There are no approved, unexported reports to export.');
  assert.equal((await update(request('/api/settings',{action:'category',name:'Bad'},adminCookie,companyA,{Origin:'https://evil.test'}))).status,403);
  const employeeId=employeeMemberships[0].id;
  await mutate(adminCookie,companyA,{action:'member',id:employeeId,role:'manager',active:true,version:1});
  await mutate(employeeCookie,companyA,{action:'category',name:'Not allowed'},403);
  assert.equal((await exportClaims(request('/api/export',{},employeeCookie,companyA))).status,403);
  await mutate(adminCookie,companyA,{action:'assignment',teamId:first.teams[0].id,memberId:employeeId,manager:true});
  await mutate(adminCookie,companyA,{action:'member',id:employeeId,role:'finance',active:true,version:2});
  const noFinanceExports=await exportClaims(request('/api/export',{},employeeCookie,companyA));assert.equal(noFinanceExports.status,409);assert.equal((await noFinanceExports.json()).error,'There are no approved, unexported reports to export.');
  await mutate(employeeCookie,companyA,{action:'category',name:'Not allowed'},403);
  assert.equal((await snapshot(employeeCookie,companyA)).people,undefined);
  await mutate(adminCookie,companyA,{action:'member',id:employeeId,role:'employee',active:false,version:3});
  assert.equal((await settings(request('/api/settings',undefined,employeeCookie,companyA))).status,403);
  await mutate(adminCookie,companyA,{action:'assignment',teamId:first.teams[0].id,memberId:employeeId,manager:false,remove:true});
  await mutate(adminCookie,companyA,{action:'member',id:employeeId,role:'admin',active:true,version:4});
  for (const change of [{role:'employee',active:true,version:5},{role:'admin',active:false,version:7}]) {
    await mutate(employeeCookie,companyA,{action:'invite',email:outsiderEmail,role:'manager',teamId:first.teams[0].id});
    const issued=await snapshot(adminCookie,companyA);
    const pending=issued.invitations.filter((invite:{email:string;accepted_at:string|null;revoked_at:string|null})=>
      invite.email===outsiderEmail && invite.accepted_at===null && invite.revoked_at===null);
    assert.equal(pending.length,1);
    const invitationId=pending[0].id;
    const delivery=await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE event_key=$1',['invitation:'+invitationId]);
    assert.equal(delivery.rows.length,1);
    const message=unseal(delivery.rows[0].payload);
    const pendingToken=new URL(message.text.split(' ').at(-1)!).searchParams.get('token');
    assert.ok(pendingToken);

    await mutate(adminCookie,companyA,{action:'member',id:employeeId,...change});
    const beforeAcceptance=await snapshot(adminCookie,companyA);
    const rejected=await accept(request('/api/invitations/accept',{token:pendingToken},otherCookie));
    assert.equal(rejected.status,400,`Invitation acceptance with issuer role ${change.role} and active=${change.active}`);
    const afterAcceptance=await snapshot(adminCookie,companyA);
    assert.equal(afterAcceptance.invitations.find((invite:{id:string})=>invite.id===invitationId)?.accepted_at,null);
    assert.equal(afterAcceptance.people.some((p:{email:string})=>p.email===outsiderEmail),false);
    assert.deepEqual(afterAcceptance.assignments,beforeAcceptance.assignments);
    await mutate(adminCookie,companyA,{action:'member',id:employeeId,role:'admin',active:true,version:change.version+1});
  }
  // Simultaneous demotions must retain one active administrator.
  const outcomes=await Promise.all([update(request('/api/settings',{action:'member',id:first.people[0].id,role:'employee',active:true,version:1},adminCookie,companyA)),update(request('/api/settings',{action:'member',id:employeeId,role:'employee',active:true,version:9},employeeCookie,companyA))]);
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
  assert.equal((await query("SELECT count(*)::int n FROM memberships WHERE company_id=$1 AND role='admin' AND active",[companyA])).rows[0].n,1);
  assert.ok(Number((await query('SELECT count(*)::int n FROM foundation_audit')).rows[0].n)>=10);
});
test('signup admits fresh and existing addresses uniformly without dispatching password resets',async context=>{
  await clearOutbox();
  await query('DELETE FROM request_limits');
  context.after(clearOutbox);
  const email='signup-response@example.test',freshEmail='signup-fresh-response@example.test';
  const stableEmail='signup-stable-response@example.test';
  const cookie=await signup(email);
  await signup(stableEmail);
  await clearOutbox();
  const destination='/claims/'+randomUUID()+'?tab=receipts&view=detail';
  const lookup=context.mock.method(tenantAuth(),'getUserByEmail',async()=>{throw new Error('Unavailable managed identity fixture');});
  try {
    for(const address of [email,freshEmail,stableEmail]){
      const response=await auth('sign-up/email',{email:address,callbackURL:origin+destination});
      assert.equal(response.status,200,await response.clone().text());
      assert.deepEqual(await response.json(),{success:true});
      assert.equal(response.headers.get('set-cookie'),null);
    }
    assert.equal(lookup.mock.callCount(),0);
  } finally { lookup.mock.restore(); }
  const mail=await queued(freshEmail,'Verify');
  const link=new URL(mail.text.split(' ').at(-1)!);
  assert.equal(link.pathname,'/sign-up');
  assert.equal(link.searchParams.get('next'),destination);
  const publicJobs=async()=>Number((await query(`SELECT count(*) FROM delivery_jobs
    WHERE starts_with(event_key,'enrollment:') AND payload<>''`)).rows[0].count);
  const reserved=await publicJobs();
  for(let index=reserved;index<16;index++){
    assert.equal((await auth('sign-up/email',{email:`recent-enrollment-${index}@example.test`})).status,200);
  }
  const extra='extra-recent-enrollment@example.test';
  const beforeDispatch=await auth('sign-up/email',{email:extra});
  assert.equal(beforeDispatch.status,503);
  const retryResponse=await beforeDispatch.json();
  assert.equal((await query('SELECT id FROM auth_verification WHERE value=$1',[extra])).rowCount,0);
  const changed=await auth('change-password',{currentPassword:password,newPassword:randomUUID()},cookie);
  assert.equal(changed.status,200,await changed.clone().text());
  const jobsBeforeReadmission=await publicJobs();
  const readmission=await Promise.all([email,stableEmail].map(address=>auth('sign-up/email',{email:address})));
  assert.deepEqual(readmission.map(response=>response.status),[200,200]);
  assert.equal(await publicJobs(),jobsBeforeReadmission);
  assert.deepEqual(await Promise.all(readmission.map(response=>response.json())),[{success:true},{success:true}]);
  await runJobs();
  const admissions=await query<{email:string;status:string}>(`
    SELECT v.value AS email,j.status FROM auth_verification v
    JOIN delivery_jobs j ON (j.event_key='enrollment:'||v.identifier OR j.event_key LIKE 'enrollment:'||v.identifier||':%')
    WHERE v.value=ANY($1::text[])`,[[email,freshEmail]]);
  assert.ok(admissions.rows.some(row=>row.email===email&&row.status==='cancelled'));
  assert.ok(admissions.rows.some(row=>row.email===freshEmail&&row.status==='qa_blocked'));
  const enrollment={token:link.searchParams.get('token'),email:freshEmail,name:'Verified signup fixture',password};
  assert.equal((await auth('complete-sign-up',enrollment)).status,200);
  assert.equal((await auth('complete-sign-up',enrollment)).status,400);
  const afterDispatch=await auth('sign-up/email',{email:extra});
  assert.equal(afterDispatch.status,503);
  assert.deepEqual(await afterDispatch.json(),retryResponse);
  await transaction(async client=>{
    await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-enrollment-mail'),hashtext('enrollment:'))");
    for(const address of [email,freshEmail]){
      const repeated=await auth('sign-up/email',{email:address,callbackURL:origin+destination});
      assert.equal(repeated.status,200,await repeated.clone().text());
      assert.deepEqual(await repeated.json(),{success:true});
    }
  });
  await query("UPDATE delivery_jobs SET created_at=now()-interval '2 minutes' WHERE event_key LIKE 'enrollment:%'");
  await query("UPDATE request_limits SET expires_at=now()-interval '1 second'");
  const stillLive=await query(`SELECT v.identifier FROM auth_verification v
    JOIN delivery_jobs j ON (j.event_key='enrollment:'||v.identifier OR j.event_key LIKE 'enrollment:'||v.identifier||':%')
    WHERE v.expires_at>now() AND v.value=ANY($1::text[])`,[[email,freshEmail]]);
  assert.equal(stillLive.rowCount,1);
  const admissionLock=await getPool().connect();
  try {
    await admissionLock.query('BEGIN');
    await admissionLock.query("SELECT pg_advisory_xact_lock(hashtext('claim-enrollment-mail'),hashtext('enrollment:'))");
    const blocked=await auth('sign-up/email',{email:extra});
    assert.equal(blocked.status,503);
    assert.deepEqual(await blocked.json(),retryResponse);
  } finally {
    await admissionLock.query('ROLLBACK');
    admissionLock.release();
  }
  for(const address of [email,freshEmail,extra]){
    const resumed=await auth('sign-up/email',{email:address});
    assert.equal(resumed.status,200);
    assert.deepEqual(await resumed.json(),{success:true});
  }
  assert.ok(await enrollmentToken(extra));
  const pending=(await query<{payload:string}>("SELECT payload FROM delivery_jobs WHERE payload<>'' AND event_key LIKE 'reset:%'")).rows;
  assert.ok(pending.every(({payload})=>unseal(payload).to!==email));
  for(let attempt=0;attempt<3;attempt++){
    assert.equal((await auth('request-password-reset',{email})).status,200);
  }
  assert.equal((await auth('request-password-reset',{email})).status,429);
  const resets=(await query<{payload:string}>("SELECT payload FROM delivery_jobs WHERE payload<>'' AND event_key LIKE 'reset:%'")).rows;
  assert.equal(resets.filter(({payload})=>unseal(payload).to===email).length,3);
  const session=await auth('get-session',undefined,cookie);
  assert.equal(session.status,200);
  assert.equal((await session.json()).user.email,email);
});

test('pending public enrollment leaves workspace reads, sign-in, and approved enrollment available',async t=>{
  const email='pending-enrollment@example.test';
  const independent='independent-enrollment@example.test';
  const adminCookie=await signin('admin@example.test');
  const prepare=async(address:string,options:Record<string,string|undefined>={})=>{
    assert.equal((await auth('sign-up/email',{email:address,...options})).status,200);
    return {email:address,token:await enrollmentToken(address),name:'Enrollment fixture',password};
  };
  const held=await prepare(email),other=await prepare(independent);
  const operatorEmail='reserved-setup-enrollment@example.test';
  fixturePublisher=operatorEmail;
  const operator=await prepare(operatorEmail,{callbackURL:'/setup'});
  const company=await createCompany(adminCookie,'Reserved invitation enrollment');
  const invitedEmail='reserved-invitation-enrollment@example.test';
  await mutate(adminCookie,company,{action:'invite',email:invitedEmail,role:'employee'});
  const callbackURL=(await queued(invitedEmail,'invitation')).text.split(' ').at(-1);
  const invited=await prepare(invitedEmail,{callbackURL});
  const provider=tenantAuth();
  const lookup=provider.getUserByEmail.bind(provider);
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  t.mock.method(provider,'getUserByEmail',async (address:string)=>{
    if(address===email) {
      started.resolve();
      await release.promise;
    }
    return lookup(address);
  });
  const enrollment=auth('complete-sign-up',held);
  const deadline=delay(5000,undefined,{ref:false}).then(()=>assert.fail('Independent work paused during enrollment'));
  try {
    await Promise.race([started.promise,deadline]);
    const workspace=await Promise.race([me(request('/api/me',undefined,adminCookie)),deadline]);
    assert.equal(workspace.status,200);
    assert.equal(getPool().idleCount,getPool().totalCount);
    const signIn=await Promise.race([auth('sign-in/email',{email:'admin@example.test',password}),deadline]);
    assert.equal(signIn.status,200,await signIn.text());
    assert.equal((await Promise.race([auth('complete-sign-up',other),deadline])).status,429);
    for(const proof of [operator,invited]){
      const completed=await Promise.race([auth('complete-sign-up',proof),deadline]);
      assert.equal(completed.status,200,await completed.text());
    }
  } finally {
    release.resolve();
  }
  assert.equal((await enrollment).status,200);
  assert.equal((await auth('complete-sign-up',other)).status,200);
  const links=await query(`SELECT a.account_id FROM auth_account a JOIN auth_user u ON u.id=a.user_id
    WHERE u.email=$1 AND a.provider_id='neander-identity'`,[email]);
  assert.equal(links.rowCount,1);
});

test('approved signup gets the next enrollment slot after public signup',async context=>{
  await query('DELETE FROM request_limits');
  const publicEmail='enrollment-slot-public@example.test',operatorEmail='enrollment-slot-operator@example.test';
  assert.equal((await auth('sign-up/email',{email:publicEmail})).status,200);
  assert.equal((await publisherSignup(operatorEmail)).status,200);
  const form=async(email:string)=>({email,token:await enrollmentToken(email),name:'Enrollment slot fixture',password});
  const publicForm=await form(publicEmail),operatorForm=await form(operatorEmail);
  const first=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),operatorLookup=Promise.withResolvers<void>();
  const provider=tenantAuth(),createUser=provider.createUser.bind(provider),lookup=provider.getUserByEmail.bind(provider);
  let operatorStarted=false;
  context.mock.method(provider,'createUser',async (input:Parameters<typeof createUser>[0])=>{
    if(input.email===publicEmail){first.resolve();await release.promise;}
    if(input.email===operatorEmail)operatorStarted=true;
    return createUser(input);
  });
  context.mock.method(provider,'getUserByEmail',async (email:string)=>{
    if(email===operatorEmail)operatorLookup.resolve();
    return lookup(email);
  });
  const ordinary=auth('complete-sign-up',publicForm);
  let approved:Promise<Response>|undefined;
  try {
    await Promise.race([first.promise,ordinary.then(()=>assert.fail('The initial enrollment did not enter the slot'))]);
    approved=auth('complete-sign-up',operatorForm);
    await Promise.race([operatorLookup.promise,approved.then(()=>assert.fail('The approved enrollment did not reach the provider lookup'))]);
    await delay(40);
    assert.equal(operatorStarted,false);
  } finally {release.resolve();}
  assert.equal((await ordinary).status,200);
  assert.equal((await approved)?.status,200);
  assert.equal(operatorStarted,true);
});
test('same-mailbox login and recovery waits leave unrelated sign-in and recovery available',async()=>{
  await query('DELETE FROM request_limits');
  const logins=['held-login-one@example.test','held-login-two@example.test'];
  for(const email of logins)await signup(email);
  const heldResetTokens=await Promise.all(logins.map(requestReset));
  const independent='recovery-during-login-wait@example.test';
  const cookie=await signup(independent);
  const {token}=await requestReset(independent);
  const pendingLogins:Promise<Response>[]=[];
  const pendingResets:Promise<Response>[]=[];
  try {
    await transaction(async client=>{
      for(const email of logins)await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email]);
      const counter=(action:string)=>createHash('sha256').update('auth:/api/auth/'+action).digest('hex');
      const buckets=[counter('sign-in/email'),counter('reset-password')];
      const admitted=async()=>Number((await query('SELECT sum(count)::int AS n FROM request_limits WHERE key=ANY($1)',[buckets])).rows[0]?.n??0);
      const before=await admitted();
      pendingLogins.push(...[0,1,2,3].map(()=>auth('sign-in/email',{email:logins[0],password})));
      pendingResets.push(...heldResetTokens.map(reset=>auth('reset-password',{token:reset.token,newPassword:randomUUID()})));
      for(let attempt=0;attempt<100&&await admitted()<before+6;attempt++)await delay(10);
      assert.equal(await admitted(),before+6);
      const deadline=delay(1400,undefined,{ref:false}).then(()=>assert.fail('An identity wait used another account’s connections'));
      assert.equal((await Promise.race([auth('sign-in/email',{email:independent,password}),deadline])).status,200);
      assert.equal((await Promise.race([me(request('/api/me',undefined,cookie)),deadline])).status,200);
      assert.equal((await Promise.race([auth('reset-password',{token,newPassword:randomUUID()}),deadline])).status,200);
    });
  } finally {
    await Promise.allSettled([...pendingLogins,...pendingResets]);
  }
  assert.deepEqual((await Promise.all(pendingResets)).map(response=>response.status),[200,200]);
  const results=(await Promise.all(pendingLogins)).map(response=>response.status);
  assert.equal(results.filter(status=>status===429).length,3);
  assert.ok(results.some(status=>[200,401].includes(status)));
});

test('a slow reset lookup leaves verification and workspace reads available',async context=>{
  const email='reset-lookup-slow@example.test';
  const cookie=await signup(email);
  const independent=await signup('workspace-during-reset-lookup@example.test');
  const {token}=await requestReset(email);
  const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const provider=tenantAuth(),lookup=provider.getUserByEmail.bind(provider);
  context.mock.method(provider,'getUserByEmail',async(address:string)=>{
    if(address===email){entered.resolve();await resume.promise;}
    return lookup(address);
  });
  const reset=auth('reset-password',{token,newPassword:randomUUID()});
  const verifications:Promise<Response>[]=[];
  try {
    await Promise.race([entered.promise,reset.then(()=>assert.fail('The reset did not reach its provider lookup'))]);
    verifications.push(...Array.from({length:6},()=>auth('send-verification-email',{email},cookie)));
    const deadline=delay(1_400,undefined,{ref:false}).then(()=>assert.fail('A provider lookup held shared database work'));
    assert.equal((await Promise.race([me(request('/api/me',undefined,independent)),deadline])).status,200);
    const verified=await Promise.race([Promise.all(verifications),deadline]);
    assert.ok(verified.every(response=>[200,429].includes(response.status)));
    assert.ok(verified.some(response=>response.status===200));
  } finally {
    resume.resolve();
    await Promise.allSettled(verifications);
  }
  assert.equal((await reset).status,200);
});

test('two slow managed provider checks leave an independent sign-in slot',async context=>{
  const held=['managed-provider-wait-one@example.test','managed-provider-wait-two@example.test'];
  for(const email of held)await signup(email);
  const independent='managed-provider-available@example.test';
  await signup(independent);
  const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const received=new Set<string>();
  const fetchRequest=globalThis.fetch;
  context.mock.method(globalThis,'fetch',async(url:RequestInfo|URL,options?:RequestInit)=>{
    if(String(url).includes('/accounts:signInWithPassword')&&typeof options?.body==='string'){
      const {email}=JSON.parse(options.body);
      if(held.includes(email)){
        received.add(email);
        if(received.size===held.length)entered.resolve();
        await resume.promise;
      }
    }
    return fetchRequest(url,options);
  });
  const pending=held.map(email=>auth('sign-in/email',{email,password}));
  try{
    await Promise.race([entered.promise,Promise.all(pending).then(()=>assert.fail('Both provider checks should be held'))]);
    const deadline=delay(1_200,undefined,{ref:false}).then(()=>assert.fail('The independent sign-in waited for a provider check'));
    const unrelated=await Promise.race([auth('sign-in/email',{email:independent,password}),deadline]);
    assert.equal(unrelated.status,200);
  }finally{resume.resolve();}
  assert.deepEqual((await Promise.all(pending)).map(response=>response.status),[200,200]);
});

test('two legacy provider lookups leave a managed session slot',async context=>{
  const legacy=['legacy-provider-wait-one@example.test','legacy-provider-wait-two@example.test'];
  const independent='session-during-legacy-lookups@example.test';
  await signup(independent);
  const hash=await hashPassword(password);
  for(const email of legacy){
    const id=randomUUID();
    await query('INSERT INTO auth_user(id,name,email,email_verified) VALUES($1,$2,$3,true)',[id,'Legacy fixture',email]);
    await query("INSERT INTO auth_account(id,account_id,provider_id,user_id,password) VALUES($1,$2,'credential',$2,$3)",
      [randomUUID(),id,hash]);
  }
  const provider=tenantAuth(),lookup=provider.getUserByEmail.bind(provider);
  const started=Promise.withResolvers<void>(),proceed=Promise.withResolvers<void>();
  const waiting=new Set<string>();
  context.mock.method(provider,'getUserByEmail',async(email:string)=>{
    if(legacy.includes(email)){
      waiting.add(email);
      if(waiting.size===legacy.length)started.resolve();
      await proceed.promise;
    }
    return lookup(email);
  });
  const pending=legacy.map(email=>auth('sign-in/email',{email,password}));
  try{
    await Promise.race([started.promise,Promise.all(pending).then(()=>assert.fail('Expected two paused legacy lookups'))]);
    const deadline=delay(1_300,undefined,{ref:false}).then(()=>assert.fail('Legacy migration occupied the managed session pool'));
    assert.equal((await Promise.race([auth('sign-in/email',{email:independent,password}),deadline])).status,200);
  }finally{
    proceed.resolve();
    await Promise.allSettled(pending);
  }
});

test('a password result obtained before provider revocation cannot create a usable session',async context=>{
  const email='provider-only-revocation-during-sign-in@example.test';
  await signup(email);
  const provider=tenantAuth();
  const identity=await provider.getUserByEmail(email);
  const verify=provider.verifyIdToken.bind(provider);
  const authenticated=Promise.withResolvers<void>();
  context.mock.method(provider,'verifyIdToken',async(...inputs:Parameters<typeof verify>)=>{
    const claims=await verify(...inputs);
    if(claims.uid===identity.uid)authenticated.resolve();
    return claims;
  });
  let pending:Promise<Response>|undefined;
  await transaction(async client=>{
    await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email]);
    pending=auth('sign-in/email',{email,password});
    await Promise.race([authenticated.promise,pending.then(()=>assert.fail('Provider authentication must precede the lock wait'))]);
    await delay(1_100);
    await provider.revokeRefreshTokens(identity.uid);
  });
  const result=await pending!;
  if(result.status===200){
    assert.equal((await me(request('/api/me',undefined,cookies(result)))).status,401);
  }else assert.equal(result.status,401);
});

test('verification leaves shared connections available while its mailbox lock is held',async()=>{
  const email='verifywhile-mailbox-locked@example.test';
  const cookie=await signup(email);
  await query('UPDATE auth_user SET email_verified=false WHERE email=$1',[email]);
  const independent=await signup('workspace-while-verification-waits@example.test');
  const pending:Promise<Response>[]=[];
  try{
    await transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email]);
      pending.push(...Array.from({length:6},()=>auth('send-verification-email',{email},cookie)));
      await delay(150);
      const deadline=delay(1_200,undefined,{ref:false}).then(()=>assert.fail('Workspace waited for verification to release connections'));
      assert.equal((await Promise.race([me(request('/api/me',undefined,independent)),deadline])).status,200);
    });
  }finally{
    const responses=await Promise.all(pending);
    assert.ok(responses.every(response=>[200,429].includes(response.status)));
    assert.ok(responses.some(response=>response.status===200));
  }
});

test('a verified mailbox reset can wait for an unsuccessful sign-in for the same address',async context=>{
  const email='reset-waits-for-sign-in@example.test';
  const cookie=await signup(email);
  assert.equal((await auth('request-password-reset',{email})).status,200);
  const token=new URL((await queued(email,'Reset')).text.split(' ').at(-1)!).searchParams.get('token');
  const independent='reset-during-same-mailbox-wait@example.test';
  await signup(independent);
  assert.equal((await auth('request-password-reset',{email:independent})).status,200);
  const independentToken=new URL((await queued(independent,'Reset')).text.split(' ').at(-1)!).searchParams.get('token');
  const hold=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const wrong='Incorrect fictional password for the overlap';
  const realFetch=globalThis.fetch;
  context.mock.method(globalThis,'fetch',async(url:RequestInfo|URL,options?:RequestInit)=>{
    if(String(url).includes('/accounts:signInWithPassword')&&typeof options?.body==='string'&&JSON.parse(options.body).password===wrong){
      hold.resolve();
      await release.promise;
      return Response.json({error:{message:'INVALID_PASSWORD'}},{status:400});
    }
    return realFetch(url,options);
  });
  const signIn=auth('sign-in/email',{email,password:wrong});
  const newPassword=randomUUID();
  const waiting:Promise<Response>[]=[];
  try{
    await Promise.race([hold.promise,signIn.then(()=>assert.fail('Expected the password check to wait'))]);
    const bucket=createHash('sha256').update('auth:/api/auth/reset-password:').digest('hex');
    const count=async()=>Number((await query('SELECT count FROM request_limits WHERE key=$1',[bucket])).rows[0]?.count??0);
    const before=await count();
    waiting.push(...[0,1].map(()=>auth('reset-password',{token,newPassword})));
    for(let attempt=0;attempt<100&&await count()<before+2;attempt++)await delay(10);
    assert.equal(await count(),before+2);
    const recovery=auth('reset-password',{token:independentToken,newPassword:randomUUID()});
    const deadline=delay(1200,undefined,{ref:false}).then(()=>assert.fail('The unrelated recovery waited for the other mailbox'));
    assert.equal((await Promise.race([recovery,deadline])).status,200);
    await delay(2200);
  }finally{release.resolve();}
  assert.equal((await signIn).status,401);
  assert.deepEqual((await Promise.all(waiting)).map(response=>response.status).sort(),[200,400]);
  assert.equal((await me(request('/api/me',undefined,cookie))).status,401);
  await signin(email,newPassword);
});

test('an invitation held by an identity update leaves workspace reads available',async()=>{
  const administrator=await signup('identity-lock-workspace-admin@example.test');
  const company=await createCompany(administrator,'Identity lock fixture');
  const email='identity-lock-invitee@example.test',invitee=await signup(email);
  await mutate(administrator,company,{action:'invite',email,role:'employee'});
  const token=new URL((await queued(email,'invitation')).text.split(' ').at(-1)!).searchParams.get('token');
  const use=()=>accept(request('/api/invitations/accept',{token},invitee));
  const deadline=delay(1000,undefined,{ref:false}).then(()=>assert.fail('Workspace requests waited for an identity update'));
  await transaction(async gate=>{
    await gate.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email]);
    assert.equal((await Promise.race([use(),deadline])).status,409);
    assert.equal((await Promise.race([settings(request('/api/settings',undefined,administrator,company)),deadline])).status,200);
  });
  assert.equal((await use()).status,200);
});

test('an unavailable reset connection leaves the existing session and mailbox link intact',async()=>{
  const email='reset-with-busy-mutation-pool@example.test';
  const cookie=await signup(email);
  assert.equal((await auth('request-password-reset',{email})).status,200);
  const token=new URL((await queued(email,'Reset')).text.split(' ').at(-1)!).searchParams.get('token');
  const pool=getPasswordResetPool();
  const occupied=await Promise.all(Array.from({length:pool.options.max??1},()=>pool.connect()));
  try{
    assert.equal((await auth('reset-password',{token,newPassword:randomUUID()})).status,503);
    assert.equal((await me(request('/api/me',undefined,cookie))).status,200);
    await signin(email);
  }finally{occupied.forEach(client=>client.release());}
  const newPassword=randomUUID();
  assert.equal((await auth('reset-password',{token,newPassword})).status,200);
  await signin(email,newPassword);
});

test('mailbox recovery has capacity while authenticated password changes are pending',async context=>{
  await query('DELETE FROM request_limits');
  const resetEmail='independent-reset-capacity@example.test';
  await signup(resetEmail);
  assert.equal((await auth('request-password-reset',{email:resetEmail})).status,200);
  const token=new URL((await queued(resetEmail,'Reset')).text.split(' ').at(-1)!).searchParams.get('token');
  const changes:{cookie:string;password:string}[]=[];
  for(let count=0;count<(getPasswordMutationPool().options.max??1);count++){
    changes.push({cookie:await signup(`pending-change-${count}@example.test`),password:randomUUID()});
  }
  const held=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const provider=tenantAuth(),update=provider.updateUser.bind(provider);
  let waiting=0;
  context.mock.method(provider,'updateUser',async (id:string,properties:Parameters<typeof update>[1])=>{
    if(changes.some(change=>change.password===properties.password)){
      if(++waiting===changes.length)held.resolve();
      await release.promise;
    }
    return update(id,properties);
  });
  const pending=changes.map(change=>auth('change-password',{currentPassword:password,newPassword:change.password},change.cookie));
  try {
    await Promise.race([held.promise,Promise.all(pending).then(()=>assert.fail('Password changes did not occupy the mutation pool'))]);
    const result=await Promise.race([auth('reset-password',{token,newPassword:randomUUID()}),
      delay(1500,undefined,{ref:false}).then(()=>assert.fail('Recovery waited for the mutation pool'))]);
    assert.equal(result.status,200);
  } finally {release.resolve();await Promise.allSettled(pending);}
  assert.ok((await Promise.all(pending)).every(response=>response.status===200));
});

test('enrollment preserves the existing session when mutation capacity is unavailable',async()=>{
  const id=randomUUID(),email='enrollment-with-busy-mutation-pool@example.test';
  await transaction(async client=>{
    await client.query('INSERT INTO auth_user (id,name,email) VALUES ($1,$2,$3)',[id,'Unverified fixture',email]);
    await client.query("INSERT INTO auth_account (id,user_id,account_id,provider_id,password) VALUES ($1,$2,$2,'credential',$3)",
      [randomUUID(),id,await hashPassword(password)]);
  });
  const cookie=await signin(email);
  assert.equal((await auth('send-verification-email',{email},cookie)).status,200);
  const token=new URL((await queued(email,'Verify')).text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(token);
  const pool=getPasswordEnrollmentPool();
  const occupied=await Promise.all(Array.from({length:pool.options.max??1},()=>pool.connect()));
  const form={email,token,name:'Verified fixture',password:randomUUID()};
  try {
    assert.equal((await auth('complete-sign-up',form)).status,503);
    const session=await (await auth('get-session',undefined,cookie)).json();
    assert.equal(session.user.id,id);
  } finally { occupied.forEach(client=>client.release()); }
  const completed=await auth('complete-sign-up',form);
  assert.equal(completed.status,200);
  assert.equal((await (await auth('get-session',undefined,cookies(completed))).json()).user.emailVerified,true);
});

function authInSeparateProcess(action:string,body:Record<string,unknown>,cookie='',interruptBeforeProvider=false) {
  const program=`
    import {readFileSync} from 'node:fs';
    import {POST} from './app/api/auth/[...all]/route.ts';
    import {getPool,getPasswordEnrollmentPool,getPasswordMutationPool,getPasswordResetPool,getPasswordSignInPool} from './db/client.ts';
    import {tenantAuth} from './server/managed-auth.ts';
    const {action,body,cookie,interruptBeforeProvider}=JSON.parse(readFileSync(0,'utf8'));
    if(interruptBeforeProvider)tenantAuth().getUserByEmail=async ()=>{
      process.stdout.write('before-provider');
      await new Promise(()=>{});
    };
    const origin=process.env.BETTER_AUTH_URL;
    const response=await POST(new Request(origin+'/api/auth/'+action,{
      method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body),
    }));
    process.stdout.write(String(response.status));
    await Promise.all([getPool().end(),getPasswordEnrollmentPool().end(),getPasswordMutationPool().end(),getPasswordResetPool().end(),getPasswordSignInPool().end()]);
  `;
  return new Promise<number|'interrupted'>((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',program],{
      stdio:['pipe','pipe','ignore'],timeout:15000,
    });
    let output='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      output+=chunk;
      if(interruptBeforeProvider&&output==='before-provider')child.kill('SIGKILL');
    });
    child.on('error',reject).on('close',(code,signal)=>{
      if(interruptBeforeProvider&&output==='before-provider'&&signal==='SIGKILL')return resolve('interrupted');
      if(code!==0||!/^\d{3}$/.test(output))return reject(new Error('Claim auth fixture process did not return an HTTP status'));
      resolve(Number(output));
    });
    child.stdin.end(JSON.stringify({action,body,cookie,interruptBeforeProvider}));
  });
}

test('a mailbox reset owns the password handoff across app processes',async()=>{
  const email='cross-instance-password@example.test';
  const cookie=await signup(email);
  const otherCookie=await signup('unrelated-during-credential-change@example.test');
  assert.equal((await auth('request-password-reset',{email})).status,200);
  const message=await queued(email,'Reset');
  const {resetIdentifier}=message;
  assert.ok(resetIdentifier);
  const resetToken=new URL(message.text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(resetToken);
  const newPassword='Cross-instance-recovery-12345';
  const staleChange={currentPassword:password,newPassword:'Cross-instance-existing-12345'};
  let resetting!:ReturnType<typeof authInSeparateProcess>;
  await transaction(async client=>{
    await client.query('SELECT id FROM auth_verification WHERE identifier=$1 FOR UPDATE',[resetIdentifier]);
    resetting=authInSeparateProcess('reset-password',{token:resetToken,newPassword});
    let waiting=false;
    for(let attempt=0;attempt<120&&!waiting;attempt++){
      waiting=Boolean((await query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'DELETE FROM auth_verification%'",
      )).rowCount);
      if(!waiting)await delay(25);
    }
    assert.ok(waiting,'The separate reset process holds the password reservation');
    assert.equal(await authInSeparateProcess('change-password',staleChange,cookie),401);
    assert.ok([401,409].includes(Number(await authInSeparateProcess('sign-in/email',{email,password}))));
    assert.equal((await me(request('/api/me',undefined,otherCookie))).status,200);
  });
  assert.equal(await resetting,200);
  assert.equal(await authInSeparateProcess('change-password',staleChange,cookie),401);
  await signin(email,newPassword);
});

test('legacy sign-in cannot enroll another password while a mailbox reset holds the handoff',async t=>{
  const email='legacy-reset-admission@example.test', localId=randomUUID();
  await query('INSERT INTO auth_user(id,name,email,email_verified) VALUES($1,$2,$3,false)',[localId,'Legacy fixture',email]);
  await query("INSERT INTO auth_account(id,account_id,provider_id,user_id,password) VALUES($1,$2,'credential',$2,$3)",
    [randomUUID(),localId,await hashPassword(password)]);
  assert.equal((await auth('request-password-reset',{email})).status,200);
  const message=await queued(email,'Reset');
  const token=new URL(message.text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(token);
  const provider=tenantAuth();
  const getUser=provider.getUserByEmail.bind(provider);
  const found=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  t.mock.method(provider,'getUserByEmail',async (address:string)=>{
    try {return await getUser(address);}
    finally {
      if(address===email) {
        found.resolve();
        await release.promise;
      }
    }
  });
  const replacement='Legacy-mailbox-recovery-12345';
  const resetting=auth('reset-password',{token,newPassword:replacement});
  try {
    await Promise.race([found.promise,resetting.then(()=>assert.fail('Expected the reset to wait for the provider'))]);
    assert.equal(await authInSeparateProcess('sign-in/email',{email,password}),409);
    await assert.rejects(getUser(email),{code:'auth/user-not-found'});
  } finally {
    release.resolve();
  }
  assert.equal((await resetting).status,200);
  assert.equal((await auth('sign-in/email',{email,password})).status,401);
  await signin(email,replacement);
});

test('an interrupted reset releases the same unexpired mailbox link',async()=>{
  const email='interrupted-password-reset@example.test';
  await signup(email);
  assert.equal((await auth('request-password-reset',{email})).status,200);
  const message=await queued(email,'Reset');
  const token=new URL(message.text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(token);
  const reset={token,newPassword:'Recovered-after-interruption-12345'};
  assert.equal(await authInSeparateProcess('reset-password',reset,'',true),'interrupted');
  assert.equal((await auth('sign-in/email',{email,password})).status,200);
  assert.equal((await auth('reset-password',reset)).status,200);
  assert.equal((await auth('reset-password',reset)).status,400);
  await signin(email,reset.newPassword);
});

test('reset expired/used tokens, password changes and session revocation',async()=>{
  // Clear rate state only in this isolated test DB between independent scenarios.
  await query('DELETE FROM auth_rate_limit'); await query("DELETE FROM request_limits WHERE key<>''");
  const email='security@example.test',cookie1=await signup(email),cookie2=await signin(email),securityCompany=await createCompany(cookie1,'Security sole admin');
  const redeem=(token:string,newPassword='Reset-password-12345')=>auth('reset-password',{token,newPassword});
  const beforeChange=await requestReset(email);
  const listing=await auth('list-sessions',undefined,cookie1);assert.equal(listing.status,200);const sessions=await listing.json();assert.equal(sessions.length,2);
  const same=await auth('change-password',{currentPassword:password,newPassword:password,revokeOtherSessions:false},cookie1);assert.equal(same.status,400);const changed=await auth('change-password',{currentPassword:password,newPassword:'New-password-123456',revokeOtherSessions:false},cookie1);
  assert.equal(changed.status,200,JSON.stringify(await changed.clone().json()));const updatedCookie=cookies(changed)||cookie1;
  assert.equal((await redeem(beforeChange.token)).status,400);
  assert.equal((await me(request('/api/me',undefined,cookie2))).status,401);
  assert.equal((await me(request('/api/me',undefined,updatedCookie))).status,200);
  assert.equal((await auth('sign-in/email',{email,password})).status,401);
  const fresh=await signin(email,'New-password-123456');
  const list=await (await auth('list-sessions',undefined,updatedCookie)).json();
  const current=await (await auth('get-session',undefined,updatedCookie)).json();
  const other=list.find((s:{token:string})=>s.token!==current.session.token);assert.ok(other);
  assert.equal((await auth('revoke-session',{token:other.token},updatedCookie)).status,200);
  assert.equal((await me(request('/api/me',undefined,fresh))).status,401);
  await query('DELETE FROM request_limits');
  const expired=await requestReset(email);
  await query("UPDATE auth_verification SET expires_at=now()-interval '1 minute' WHERE identifier=$1",[expired.identifier]);
  assert.equal((await redeem(expired.token)).status,400);
  const {token}=await requestReset(email), second=await requestReset(email);
  assert.notEqual(token,second.token);
  const results=await Promise.all([redeem(token),redeem(second.token)]);
  const statuses=results.map(result=>result.status).sort();
  assert.equal(statuses[0],200);
  assert.ok([400,409].includes(statuses[1]));
  for(const earlier of [token,second.token])assert.equal((await redeem(earlier,'Replay-password-12345')).status,400);
  assert.equal((await me(request('/api/me',undefined,updatedCookie))).status,401);
  const resetCookie=await signin(email,'Reset-password-12345');assert.equal(Number((await query("SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND user_id=(SELECT id FROM auth_user WHERE email=$2) AND active AND role='admin'",[securityCompany,email])).rows[0].n),1);
  const secretAuditRows=JSON.stringify((await query('SELECT action,target FROM foundation_audit WHERE company_id=$1',[securityCompany])).rows);for(const secret of [password,'New-password-123456','Reset-password-12345','Replay-password-12345',token!,other.token,current.session.token,cookie1,cookie2])assert.ok(!secretAuditRows.includes(secret),`foundation audit leaked credential material`);
  const outsiderCookie=await signin('outsider@example.test');
  const outsiderSession=await (await auth('get-session',undefined,outsiderCookie)).json();
  await auth('revoke-session',{token:outsiderSession.session.token},resetCookie);
  assert.equal((await me(request('/api/me',undefined,outsiderCookie))).status,200);
  await query("UPDATE auth_session SET expires_at=now()-interval '1 minute' WHERE user_id=(SELECT id FROM auth_user WHERE email=$1)",[email]);
  assert.equal((await me(request('/api/me',undefined,resetCookie))).status,401);
  await query('DELETE FROM auth_rate_limit'); await query("DELETE FROM request_limits WHERE key<>''");
  const unknown=await auth('request-password-reset',{email:'absent@example.test'});const known=await auth('request-password-reset',{email});assert.deepEqual(await unknown.json(),await known.json());
  assert.equal((await auth('request-password-reset',{email,redirectTo:'https://evil.test'})).status,403);
  await query('DELETE FROM auth_rate_limit'); await query("DELETE FROM request_limits WHERE key<>''");
  const attempts=[];for(let i=0;i<7;i++)attempts.push((await auth('sign-in/email',{email,password:'incorrect-password-12345'})).status);
  assert.ok(attempts.includes(429),'Authentication rate limiting must reject excess attempts');
});

for(const action of ['change-password','reset-password'] as const) {
  test(`${action} keeps earlier reset links invalid when refresh-token revocation fails`,async t=>{
    await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
    const email=`${action}-revoke-failure@example.test`,cookie=await signup(email);
    const account=(await query<{id:string}>('SELECT id FROM auth_user WHERE email=$1',[email])).rows[0];
    const earlier=await requestReset(email),selected=await requestReset(email);
    assert.notEqual(earlier.identifier,selected.identifier);
    for(const {identifier} of [earlier,selected]) {
      assert.equal(await transaction(c=>eligibleVersionedAccountLink(c,identifier,account.id)),true);
    }

    const newPassword=randomUUID();
    const revoke=t.mock.method(tenantAuth(),'revokeRefreshTokens',async()=>{
      throw new HttpError(503,'Fixture could not revoke refresh tokens.');
    });
    try {
      const result=action==='change-password'
        ? await auth(action,{currentPassword:password,newPassword},cookie)
        : await auth(action,{token:selected.token,newPassword});
      assert.equal(result.status,503);
      assert.equal(revoke.mock.callCount(),1);
    } finally {revoke.mock.restore();}

    await signin(email,newPassword);
    for(const {identifier} of [earlier,selected]) {
      assert.equal(await transaction(c=>eligibleVersionedAccountLink(c,identifier,account.id)),false);
    }
    if(action==='reset-password') {
      assert.equal((await query('SELECT id FROM auth_verification WHERE identifier=$1',[selected.identifier])).rowCount,0);
    }
  });
}

test('an ambiguous provider password change revokes other local sessions',async context=>{
  await query('DELETE FROM request_limits');
  const email='password-change-response-lost@example.test';
  const active=await signup(email),older=await signin(email);
  const priorSession=(await (await auth('get-session',undefined,older)).json()).session.id;
  const provider=tenantAuth(),updatePassword=provider.updateUser.bind(provider);
  const update=context.mock.method(provider,'updateUser',async (...args:Parameters<typeof provider.updateUser>)=>{
    await updatePassword(...args);
    throw new Error('Fixture lost the provider response');
  });
  try {
    const changed=await auth('change-password',{currentPassword:password,newPassword:randomUUID()},active);
    assert.equal(changed.status,503);
    assert.equal((await me(request('/api/me',undefined,older))).status,401);
    assert.equal((await query('SELECT id FROM auth_session WHERE id=$1',[priorSession])).rowCount,0);
  } finally { update.mock.restore(); }
});

test('deferred enrollment preserves an already issued mailbox reset',async context=>{
  await query('DELETE FROM request_limits');
  await clearOutbox();
  const id=randomUUID(),email='enrollment-defers-before-password-write@example.test';
  await query('INSERT INTO auth_user (id,name,email) VALUES ($1,$2,$3)',[id,'Deferred signup',email]);
  const reset=await requestReset(email);
  assert.equal((await auth('sign-up/email',{email})).status,200);
  const token=await enrollmentToken(email);
  const provider=tenantAuth();
  const enrollment=context.mock.method(provider,'createUser',async()=>{throw new TenantPasswordEnrollmentNotStarted();});
  try {
    const completion=await auth('complete-sign-up',{token,email,name:'Deferred signup',password:randomUUID()});
    assert.equal(completion.status,503);
    assert.equal(enrollment.mock.callCount(),1);
    assert.equal(await transaction(client=>eligibleVersionedAccountLink(client,reset.identifier,id)),true);
  } finally { enrollment.mock.restore(); }
  const newPassword=randomUUID();
  assert.equal((await auth('reset-password',{token:reset.token,newPassword})).status,200);
  await signin(email,newPassword);
});

for(const action of ['reset-password','change-password'] as const) {
 test(`invitation acceptance rejects a session when ${action} starts after authentication`,async context=>{
  await query('DELETE FROM request_limits');
  const email=`invitation-during-${action}@example.test`;
  const recipient=await signup(email);
  const current=action==='change-password'?await signin(email):undefined;
  const admin=await signup(`inviter-during-${action}@example.test`);
  const company=await createCompany(admin,'Pending recovery invitation');
  await mutate(admin,company,{action:'invite',email,role:'employee'});
  const invite=new URL((await queued(email,'invitation')).text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(invite);
  const reset=action==='reset-password'?await requestReset(email):undefined;
  const account=(await query<{id:string;uid:string}>(`SELECT u.id,a.account_id AS uid FROM auth_user u
    JOIN auth_account a ON a.user_id=u.id AND a.provider_id='neander-identity' WHERE u.email=$1`,[email])).rows[0];
  const provider=tenantAuth(), find=provider.getUser.bind(provider), updatePassword=provider.updateUser.bind(provider);
  const authenticated=Promise.withResolvers<void>(),allowSession=Promise.withResolvers<void>();
  const providerStarted=Promise.withResolvers<void>(),allowUpdate=Promise.withResolvers<void>();
  let held=false;
  context.mock.method(provider,'getUser',async (uid:string)=>{
    const result=await find(uid);
    if(uid===account.uid&&!held){held=true;authenticated.resolve();await allowSession.promise;}
    return result;
  });
  context.mock.method(provider,'updateUser',async (...args:Parameters<typeof provider.updateUser>)=>{
    if(args[0]===account.uid){providerStarted.resolve();await allowUpdate.promise;}
    return updatePassword(...args);
  });
  const accepting=accept(request('/api/invitations/accept',{token:invite},recipient));
  let resetting:Promise<Response>|undefined;
  try {
    await Promise.race([authenticated.promise,accepting]);
    const newPassword=randomUUID();
    resetting=reset?auth('reset-password',{token:reset.token,newPassword})
      :auth('change-password',{currentPassword:password,newPassword},current);
    await Promise.race([providerStarted.promise,resetting]);
    allowSession.resolve();
    assert.equal((await accepting).status,401);
    assert.equal((await query('SELECT 1 FROM memberships WHERE company_id=$1 AND user_id=$2',[company,account.id])).rowCount,0);
    const tokenHash=createHash('sha256').update(invite).digest('hex');
    assert.equal((await query('SELECT accepted_at FROM invitations WHERE token_hash=$1',[tokenHash])).rows[0].accepted_at,null);
  } finally {
    allowSession.resolve();
    allowUpdate.resolve();
    await Promise.allSettled([accepting,resetting]);
  }
  assert.equal((await resetting)?.status,200);
 });
}

test('pending current-password checks leave room for unrelated account recovery',async context=>{
  await clearOutbox();
  const emails=['pending-current-password-one@example.test','pending-current-password-two@example.test'];
  const cookies=[];
  for(const email of emails)cookies.push(await signup(email));
  const recoveryEmail='reset-during-pending-change@example.test';
  await signup(recoveryEmail);
  const reset=await requestReset(recoveryEmail);
  const paused=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const incorrect='Incorrect fictional current password';
  const realFetch=globalThis.fetch;
  let held=0;
  context.mock.method(globalThis,'fetch',async (url:RequestInfo|URL,init?:RequestInit)=>{
    if(String(url).includes('/accounts:signInWithPassword')&&typeof init?.body==='string'&&JSON.parse(init.body).password===incorrect){
      if(++held===2)paused.resolve();
      await release.promise;
      return Response.json({error:{message:'INVALID_PASSWORD'}},{status:400});
    }
    return realFetch(url,init);
  });
  const changes=cookies.map(cookie=>auth('change-password',{currentPassword:incorrect,newPassword:randomUUID()},cookie));
  try {
    await Promise.race([paused.promise,Promise.all(changes).then(()=>assert.fail('Expected two pending password checks'))]);
    assert.equal((await auth('reset-password',{token:reset.token,newPassword:randomUUID()})).status,200);
  } finally {
    release.resolve();
    await Promise.allSettled(changes);
  }
  assert.deepEqual((await Promise.all(changes)).map(response=>response.status),[401,401]);
});

test('unrelated password reset completes while two enrollment lookups wait for the provider',async context=>{
  await clearOutbox();
  const owner='reset-during-enrollment@example.test';
  await signup(owner);
  const reset=await requestReset(owner);
  const emails=['enrollment-delay-one@example.test','enrollment-delay-two@example.test'];
  const forms=[];
  for(const [index,email] of emails.entries()){
    const requested=index===1?await publisherSignup(email):await auth('sign-up/email',{email});
    assert.equal(requested.status,200);
    forms.push({email,token:await enrollmentToken(email),name:'Enrollment delay fixture',password});
  }
  const provider=tenantAuth(),find=provider.getUserByEmail.bind(provider);
  const pending=Promise.withResolvers<void>();
  const releases=emails.map(()=>Promise.withResolvers<void>());
  let held=0;
  context.mock.method(provider,'getUserByEmail',async (email:string)=>{
    const index=emails.indexOf(email);
    if(index>=0){
      if(++held===2)pending.resolve();
      await releases[index].promise;
    }
    return find(email);
  });
  const signups=forms.map(form=>auth('complete-sign-up',form));
  try {
    await Promise.race([pending.promise,delay(1500,undefined,{ref:false})
      .then(()=>assert.fail('Expected the regular and approved enrollment lookups to wait'))]);
    assert.equal((await auth('reset-password',{token:reset.token,newPassword:randomUUID()})).status,200);
    releases[0].resolve();
    assert.equal((await signups[0]).status,200);
  } finally {
    for(const release of releases)release.resolve();
    await Promise.allSettled(signups);
  }
  assert.deepEqual((await Promise.all(signups)).map(response=>response.status),[200,200]);
});

test('mailbox recovery can finish while two other password changes wait on the provider',async context=>{
  await clearOutbox();
  const addresses=['active-password-change-one@example.test','active-password-change-two@example.test'];
  const sessions=[];
  for(const address of addresses)sessions.push(await signup(address));
  const recoveryEmail='reset-during-provider-writes@example.test';
  await signup(recoveryEmail);
  const reset=await requestReset(recoveryEmail);
  const uids=(await query<{uid:string}>(`SELECT a.account_id AS uid FROM auth_account a
    JOIN auth_user u ON u.id=a.user_id WHERE u.email=ANY($1) AND a.provider_id='neander-identity'`,[addresses])).rows.map(row=>row.uid);
  const provider=tenantAuth(),update=provider.updateUser.bind(provider);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  let waiting=0;
  context.mock.method(provider,'updateUser',async (uid:string,fields:Parameters<typeof update>[1])=>{
    if(uids.includes(uid)){
      if(++waiting===2)entered.resolve();
      await release.promise;
    }
    return update(uid,fields);
  });
  const changes=sessions.map(cookie=>auth('change-password',{currentPassword:password,newPassword:randomUUID()},cookie));
  try {
    await Promise.race([entered.promise,Promise.all(changes).then(()=>assert.fail('Expected both provider updates to wait'))]);
    assert.equal((await auth('reset-password',{token:reset.token,newPassword:randomUUID()})).status,200);
  } finally {
    release.resolve();
    await Promise.allSettled(changes);
  }
  assert.deepEqual((await Promise.all(changes)).map(response=>response.status),[200,200]);
});

test('a second mailbox can recover while an unrelated provider reset waits',async context=>{
  await clearOutbox();
  const first='pending-reset-write@example.test',second='independent-reset-write@example.test';
  await signup(first);await signup(second);
  const firstLink=await requestReset(first),secondLink=await requestReset(second);
  const {rows:[{uid}]}=await query<{uid:string}>(`SELECT a.account_id AS uid FROM auth_account a
    JOIN auth_user u ON u.id=a.user_id WHERE u.email=$1 AND a.provider_id='neander-identity'`,[first]);
  const provider=tenantAuth(),update=provider.updateUser.bind(provider);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  context.mock.method(provider,'updateUser',async (target:string,fields:Parameters<typeof update>[1])=>{
    if(target===uid){entered.resolve();await release.promise;}
    return update(target,fields);
  });
  const waiting=auth('reset-password',{token:firstLink.token,newPassword:randomUUID()});
  try {
    await Promise.race([entered.promise,waiting.then(()=>assert.fail('Expected the first provider update to wait'))]);
    assert.equal((await auth('reset-password',{token:secondLink.token,newPassword:randomUUID()})).status,200);
  } finally {
    release.resolve();
  }
  assert.equal((await waiting).status,200);
});

test('settings denies a session revoked while provider authentication is pending',async context=>{
  await clearOutbox();
  const email='settings-recovery-overlap@example.test';
  const cookie=await signup(email);
  const company=await createCompany(cookie,'Original settings fixture');
  const reset=await requestReset(email);
  const {uid}=(await query<{uid:string}>(`SELECT a.account_id AS uid FROM auth_account a
    JOIN auth_user u ON u.id=a.user_id WHERE u.email=$1 AND a.provider_id='neander-identity'`,[email])).rows[0];
  const provider=tenantAuth(),find=provider.getUser.bind(provider);
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  let held=false;
  context.mock.method(provider,'getUser',async (id:string)=>{
    const user=await find(id);
    if(id===uid&&!held){held=true;started.resolve();await release.promise;}
    return user;
  });
  const pending=update(request('/api/settings',
    {action:'policy',name:'Stale settings update',currency:'EUR',receiptThresholdMinor:'1000',version:1},cookie,company));
  try {
    await Promise.race([started.promise,pending.then(()=>assert.fail('Expected the settings request to wait for authentication'))]);
    assert.equal((await auth('reset-password',{token:reset.token,newPassword:randomUUID()})).status,200);
  } finally {
    release.resolve();
  }
  assert.equal((await pending).status,401);
  assert.equal((await query('SELECT name FROM companies WHERE id=$1',[company])).rows[0].name,'Original settings fixture');
});

test('a pending reset link remains usable after an enrollment lookup fails',async context=>{
  await clearOutbox();
  const email='enrollment-lookup-retry@example.test';
  const id=randomUUID();
  await query('INSERT INTO auth_user(id,name,email,email_verified) VALUES($1,$2,$3,false)',[id,'Pending signup',email]);
  const reset=await requestReset(email);
  assert.equal((await auth('sign-up/email',{email})).status,200);
  const token=await enrollmentToken(email);
  const lookup=context.mock.method(tenantAuth(),'getUserByEmail',async()=>{
    throw new Error('Fixture provider lookup unavailable');
  });
  try {
    const pending=await auth('complete-sign-up',{email,token,name:'Pending signup',password});
    assert.equal(pending.status,503);
    assert.equal(lookup.mock.callCount(),1);
  } finally {
    lookup.mock.restore();
  }
  assert.equal(await transaction(client=>eligibleVersionedAccountLink(client,reset.identifier,id)),true);
  assert.equal((await auth('reset-password',{token:reset.token,newPassword:randomUUID()})).status,200);
});

test('a reset link and its pending email survive a deferred enrollment',async t=>{
  await clearOutbox();
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const email='deferred-enrollment@example.invalid',id=randomUUID();
  await query('INSERT INTO auth_user (id,name,email,email_verified) VALUES ($1,$2,$3,false)',[id,'Deferred enrollment',email]);
  const {token,identifier}=await requestReset(email),newPassword=randomUUID();
  assert.equal((await auth('sign-up/email',{email})).status,200);
  const {rows:deliveries}=await query<{id:string;event_key:string}>("SELECT id,event_key FROM delivery_jobs WHERE company_id IS NULL ORDER BY event_key");
  assert.equal(deliveries.length,2);
  const started=Promise.withResolvers(),unblock=Promise.withResolvers();
  const enrollment=t.mock.method(tenantAuth(),'createUser',async()=>{
    started.resolve(undefined);
    await unblock.promise;
    throw new TenantPasswordEnrollmentNotStarted();
  });
  const resetting=auth('reset-password',{token,newPassword});
  try {
    await Promise.race([started.promise,resetting]);
    assert.equal(enrollment.mock.callCount(),1);
    assert.equal(await transaction(c=>eligibleVersionedAccountLink(c,identifier,id)),false);
    assert.equal((await auth('sign-up/email',{email})).status,503);
    assert.equal((await query('SELECT id FROM delivery_jobs WHERE company_id IS NULL')).rowCount,2);
    const aws=await startAwsFixture();
    await mockMail(aws,async()=>{
      await runJobs(fetch,2);
      for(const delivery of deliveries){
        const row=await state(delivery.event_key);
        assert.deepEqual([row.status,row.attempts],['retry',0]);
      }
      assert.equal(aws.emailRequests.length,0);
      unblock.resolve(undefined);
      assert.equal((await resetting).status,503);
      assert.equal(await transaction(c=>eligibleVersionedAccountLink(c,identifier,id)),true);
      for(const delivery of deliveries)await due(delivery.id);
      await runJobs(fetch,2);
      for(const delivery of deliveries){
        const row=await state(delivery.event_key);
        assert.deepEqual([row.status,row.attempts],['queued',1]);
      }
      assert.deepEqual(aws.emailRequests.map(({recipients})=>recipients),[[email],[email]]);
    });
  } finally {
    unblock.resolve(undefined);
    await resetting;
    enrollment.mock.restore();
  }
  assert.equal((await auth('reset-password',{token,newPassword})).status,200);
  assert.equal(await transaction(c=>eligibleVersionedAccountLink(c,identifier,id)),false);
  await signin(email,newPassword);
});

test('unverified legacy passwords leave mutation connections available for recovery',async context=>{
  await clearOutbox();
  const recoveryEmail='independent-during-legacy-checks@example.test';
  await signup(recoveryEmail);
  const reset=await requestReset(recoveryEmail);
  const hash=await hashPassword(password);
  const legacyEmails=['legacy-check-one@example.test','legacy-check-two@example.test'];
  for(const email of legacyEmails){
    const id=randomUUID();
    await query('INSERT INTO auth_user(id,name,email,email_verified) VALUES($1,$2,$3,true)',[id,'Legacy password fixture',email]);
    await query("INSERT INTO auth_account(id,account_id,provider_id,user_id,password) VALUES($1,$2,'credential',$2,$3)",
      [randomUUID(),id,hash]);
  }
  const stopped=Promise.withResolvers<void>();
  const checkPassword='Incorrect fictional legacy password';
  const callbacks:Array<(error:null,key:Buffer)=>void>=[];
  const original=crypto.scrypt;
  const proof=context.mock.method(crypto,'scrypt',(candidate:unknown,...args:unknown[])=>{
    if(candidate!==checkPassword)return Reflect.apply(original,crypto,[candidate,...args]);
    callbacks.push(args.at(-1) as (error:null,key:Buffer)=>void);
    if(callbacks.length===2)stopped.resolve();
  });
  syncBuiltinESMExports();
  const pending=legacyEmails.map(email=>auth('sign-in/email',{email,password:checkPassword}));
  try {
    await Promise.race([stopped.promise,Promise.all(pending).then(()=>assert.fail('Expected both pending legacy password checks'))]);
    assert.equal((await auth('reset-password',{token:reset.token,newPassword:randomUUID()})).status,200);
  } finally {
    for(const callback of callbacks)callback(null,Buffer.alloc(64));
    proof.mock.restore();
    syncBuiltinESMExports();
    await Promise.allSettled(pending);
  }
  assert.deepEqual((await Promise.all(pending)).map(response=>response.status),[401,401]);
});

test('requesting a reset waits for a concurrent legacy sign-in before queuing mail',async()=>{
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const email='queued-legacy-recovery@example.test',id=randomUUID();
  await query('INSERT INTO auth_user (id,name,email,email_verified) VALUES ($1,$2,$3,true)',[id,'Queued recovery',email]);
  await query("INSERT INTO auth_account(id,account_id,provider_id,user_id,password) VALUES($1,$2,'credential',$2,$3)",
    [randomUUID(),id,await hashPassword(password)]);
  const secondEmail='second-queued-recovery@example.test';
  await query('INSERT INTO auth_user (id,name,email,email_verified) VALUES ($1,$2,$3,true)',[randomUUID(),'Second queued recovery',secondEmail]);
  const unrelatedEmail='unrelated-credential-change@example.test';
  const unrelated=await signup(unrelatedEmail);
  const started:Promise<Response>[]=[];
  await transaction(async gate=>{
    await gate.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email]);
    await gate.query("SELECT pg_advisory_xact_lock(hashtext('claim-password-mutation'),hashtext($1))",[secondEmail]);
    const waitForLock=async (namespace:string)=>{
      for(let turn=0;turn<100;turn++){
        const {rows:[{waiting}]}=await gate.query<{waiting:boolean}>(`SELECT EXISTS(
          SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted
          AND classid=hashtext($1)::oid AND objid=hashtext($2)::oid
        ) AS waiting`,[namespace,email]);
        if(waiting)return;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.fail('The account operation must wait for its turn');
    };
    started.push(auth('sign-in/email',{email,password}));
    await waitForLock('claim-identity');
    let completed=0;
    for(const address of [email,secondEmail]) {
      started.push(auth('request-password-reset',{email:address}).finally(()=>{completed++;}));
    }
    const admitted=[email,secondEmail].map(address=>createHash('sha256').update('auth:/api/auth/request-password-reset:'+address).digest('hex'));
    for(let turn=0;turn<100;turn++) {
      if((await gate.query('SELECT key FROM request_limits WHERE key=ANY($1)',[admitted])).rowCount===2)break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal((await gate.query('SELECT key FROM request_limits WHERE key=ANY($1)',[admitted])).rowCount,2);
    const changed=await auth('change-password',{currentPassword:password,newPassword:randomUUID()},unrelated);
    assert.equal(changed.status,200,JSON.stringify(await changed.clone().json()));
    assert.equal(completed,0,'Both held account operations remain pending during the unrelated update');
  });
  const [signIn,recovery,secondRecovery]=await Promise.all(started);
  assert.equal(signIn.status,200);
  assert.equal(recovery.status,200);
  assert.equal(secondRecovery.status,200);
  const unknown=await auth('request-password-reset',{email:'absent-queued-recovery@example.test'});
  assert.deepEqual(await recovery.json(),await unknown.json());
  const message=await queued(email,'Reset');
  const token=new URL(message.text.split(' ').at(-1)!).searchParams.get('token');
  assert.ok(token);
  assert.equal((await auth('reset-password',{token,newPassword:randomUUID()})).status,200);
});

test('managed sign-in does not delay issuing a reset email',async context=>{
  await query('DELETE FROM request_limits');
  const email='managed-sign-in-reset@example.test';
  await signup(email);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const original=globalThis.fetch;
  context.mock.method(globalThis,'fetch',async (url:RequestInfo|URL,init?:RequestInit)=>{
    if(String(url).includes('/accounts:signInWithPassword')&&typeof init?.body==='string'&&JSON.parse(init.body).email===email) {
      entered.resolve();
      await release.promise;
    }
    return original(url,init);
  });
  const signIn=auth('sign-in/email',{email,password});
  let reset:Promise<Response>|undefined;
  try {
    await Promise.race([entered.promise,signIn.then(()=>assert.fail('Expected a pending managed sign-in'))]);
    reset=auth('request-password-reset',{email});
    const timeout=new Promise<Response>((_,reject)=>setTimeout(()=>reject(new Error('Reset issuance waited for sign-in')),1_500).unref());
    const result=await Promise.race([reset,timeout]);
    assert.equal(result.status,200);
    assert.ok((await queued(email,'Reset')).resetIdentifier);
  } finally {
    release.resolve();
    await Promise.allSettled([signIn,reset]);
  }
  assert.equal((await signIn).status,200);
});

async function clearOutbox() {
  await query('DELETE FROM delivery_attempts');
  await query('DELETE FROM delivery_jobs');
}

test('employee imports and individual invitations share a company budget and recovery is processed first',async()=>{
  await clearOutbox();
  await query('DELETE FROM request_limits');
  const admin=await signin('admin@example.test');
  const company=await createCompany(admin,'Invitation budget');
  const invite={action:'invite',email:'individual-budget@example.test',role:'employee'};
  const apply=(count:number)=>importEmployees(request('/api/import',{
    action:'apply',type:'employees',csv:['email,role,team_id',...Array.from({length:count},(_,i)=>`budget-${i}@example.test,employee,`)].join('\n'),
  },admin,company,{'Idempotency-Key':randomUUID()}));
  const countJobs=async()=>(await query('SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1',[company])).rows[0].n;
  await mutate(admin,company,invite);
  await query("UPDATE delivery_jobs SET status='qa_blocked' WHERE company_id=$1",[company]);
  assert.equal((await apply(100)).status,429);
  assert.equal(await countJobs(),1);
  assert.equal((await query('SELECT count(*)::int AS n FROM invitations WHERE company_id=$1',[company])).rows[0].n,1);
  await query("UPDATE delivery_jobs SET status='pending' WHERE company_id=$1",[company]);
  assert.equal((await apply(99)).status,200);
  await query("UPDATE delivery_jobs SET created_at=now()-interval '25 hours',next_at=now()-interval '1 minute' WHERE company_id=$1",[company]);
  await mutate(admin,company,{...invite,email:'next-budget@example.test'},429);
  assert.equal(await countJobs(),100);

  const email='security@example.test';
  assert.equal((await auth('request-password-reset',{email})).status,200);
  assert.ok((await queued(email,'Reset')).resetIdentifier);
  const noDispatch:typeof fetch=async()=>assert.fail('Synthetic recipients do not dispatch');
  assert.equal((await runJobs(noDispatch,1)).processed,1);
  assert.deepEqual((await query('SELECT status FROM delivery_jobs WHERE company_id IS NULL')).rows,[{status:'qa_blocked'}]);
  assert.equal((await query("SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1 AND status='pending'",[company])).rows[0].n,100);

  const [failed, released]=(await query<{id:string}>(
    'SELECT id FROM delivery_jobs WHERE company_id=$1 ORDER BY id LIMIT 2',[company],
  )).rows;
  await query('UPDATE delivery_jobs SET created_at=now() WHERE company_id=$1 AND id<>$2',[company,failed.id]);
  await query("UPDATE delivery_jobs SET status='failed',managed_phase='prepared',managed_request=$2,attempts=1 WHERE id=$1",[failed.id,preparedTestDelivery()]);
  await mutate(admin,company,{...invite,email:'next-budget@example.test'});
  const retry={action:'retryDelivery',id:failed.id};
  await mutate(admin,company,retry,429);
  assert.equal((await query('SELECT status FROM delivery_jobs WHERE id=$1',[failed.id])).rows[0].status,'failed');
  await query("UPDATE delivery_jobs SET status='qa_blocked' WHERE id=$1",[released.id]);
  const dailyLimit=await mutate(admin,company,{...invite,email:'daily-budget@example.test'},429);
  assert.match((await dailyLimit.json()).error,/recipients in 24 hours/);
  await mutate(admin,company,retry);
  assert.equal((await query('SELECT status FROM delivery_jobs WHERE id=$1',[failed.id])).rows[0].status,'retry');

  await query("UPDATE delivery_jobs SET created_at=now()-interval '25 hours' WHERE company_id=$1",[company]);
  const [unknown, receipted]=(await query<{id:string;event_key:string}>(
    "SELECT id,event_key FROM delivery_jobs WHERE company_id=$1 AND status='pending' ORDER BY id LIMIT 2",[company],
  )).rows;
  await query("UPDATE delivery_jobs SET status='uncertain',managed_phase='unknown',managed_request=$2 WHERE id=$1",[unknown.id,preparedTestDelivery()]);
  await query("UPDATE delivery_jobs SET status='queued',managed_phase='receipted',managed_request=$2 WHERE id=$1",[receipted.id,preparedTestDelivery()]);
  const replacement={...invite,email:'expired-budget@example.test'};
  await mutate(admin,company,replacement,429);
  await query("UPDATE invitations SET expires_at=now()-interval '1 minute' WHERE company_id=$1 AND id IN ($2,$3)",
    [company,unknown.event_key.slice(11),receipted.event_key.slice(11)]);
  await mutate(admin,company,replacement);
  await mutate(admin,company,{...replacement,email:'expired-budget-second@example.test'});
  await mutate(admin,company,{...replacement,email:'expired-budget-third@example.test'},429);
  assert.equal((await state(unknown.event_key)).status,'uncertain');
  assert.equal((await state(receipted.event_key)).status,'queued');
  await mutate(admin,company,{action:'retryDelivery',id:unknown.id},409);
  await mutate(admin,company,{action:'retryDelivery',id:receipted.id},409);
});

const state=async (event:string)=>(await query<{id:string;status:string;attempts:number;provider_id:string|null;managed_request:string|null;managed_phase:string|null}>(
  'SELECT id,status,attempts,provider_id,managed_request,managed_phase FROM delivery_jobs WHERE event_key=$1',[event],
)).rows[0];

test('a company lock timeout does not consume the last managed delivery attempt',async()=>{
  await clearOutbox();
  const companyId=String((await query('SELECT id FROM companies LIMIT 1')).rows[0].id);
  const event='company-contention-retry', first='company-contention-first-send';
  const aws=await startAwsFixture({autoAccept:false});
  try {
    await mockMail(aws,async()=>{
      const message={to:'retry@claim.example.invalid',subject:'Fictional retry',text:'Retry fixture'};
      await queueEmail(message,event,undefined,companyId);
      await queueEmail(message,first,undefined,companyId);
      const prepared=sealRequest(JSON.stringify({...message,to:[message.to],html:'<p>Retry fixture</p>'}));
      await query("UPDATE delivery_jobs SET attempts=4,status='retry',managed_phase='prepared',managed_request=$2 WHERE event_key=$1",[event,prepared]);
      await transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
        const deferred=await Promise.all([runJobs(undefined,1),runJobs(undefined,1)]);
        assert.ok(deferred.every(batch=>batch.processed===1));
      });
      const deferred=await state(event);
      const deferredFirst=await state(first);
      assert.deepEqual([deferred.status,deferred.attempts,deferred.managed_phase,deferred.managed_request],['retry',4,'prepared',prepared]);
      assert.deepEqual([deferredFirst.status,deferredFirst.attempts,deferredFirst.managed_phase,deferredFirst.managed_request],['retry',0,null,null]);
      assert.equal(aws.emailRequests.length,0);
      await query("UPDATE delivery_jobs SET next_at=now()-interval '1 second' WHERE event_key=$1",[event]);
      assert.equal((await runJobs(undefined,1)).processed,1);
      assert.equal(aws.emailRequests.length,1);
      assert.deepEqual([(await state(event)).status,(await state(event)).attempts],['queued',5]);
      await due(deferredFirst.id);
      assert.equal((await runJobs(undefined,1)).processed,1);
      assert.equal(aws.emailRequests.filter(({key})=>key==='claim-'+deferredFirst.id).length,1);
      assert.deepEqual([(await state(first)).status,(await state(first)).attempts],['queued',1]);
    });
  } finally { await aws.close(); }
});

test('a bounded delivery batch reserves a company claim when older account receipts are due',async()=>{
  await clearOutbox();
  const companyId=String((await query('SELECT id FROM companies LIMIT 1')).rows[0].id);
  const message={to:'queued@example.test',subject:'Queue fixture',text:'Fictional queue notice'};
  await queueEmail(message,'reset:poll-first');
  await queueEmail(message,'reset:poll-second');
  await query(`UPDATE delivery_jobs SET status='uncertain',managed_phase='unknown',managed_request=$1,
    next_at=now()-interval '1 minute' WHERE company_id IS NULL`,[preparedTestDelivery()]);
  await queueEmail(message,'company-mail',undefined,companyId);
  await queueEmail({...message,resetIdentifier:'queue-fixture'},'reset:new-send');
  const unavailableReceipt:typeof fetch=async()=>new Response(null,{status:404});
  assert.equal((await runJobs(unavailableReceipt,1)).processed,1);
  assert.equal((await state('reset:new-send')).status,'qa_blocked');
  const recipient='retry@claim.example.invalid';
  const body=JSON.stringify({to:[recipient],subject:message.subject,text:message.text,html:'<p>Fictional queue notice</p>'});
  await queueEmail({...message,to:recipient},'reset:retry-send');
  const retry=await state('reset:retry-send');
  await query(`UPDATE delivery_jobs SET status='retry',managed_phase='unknown',managed_request=$2,attempts=1
    WHERE id=$1`,[retry.id,sealRequest(body)]);
  const aws=await startAwsFixture({autoAccept:false});
  await mockMail(aws,async()=>{
    assert.equal((await runJobs(fetch,2)).processed,2);
    assert.equal((await state('reset:retry-send')).status,'queued');
    assert.deepEqual(aws.emailRequests.map(({key,body})=>({key,body})),[{key:'claim-'+retry.id,body}]);
    assert.equal(aws.receiptReads.length,0);
  });
  assert.equal((await state('company-mail')).status,'qa_blocked');
  assert.equal((await query("SELECT count(*)::int AS n FROM delivery_jobs WHERE status='uncertain' AND next_at<=now()")).rows[0].n,2);
  assert.equal((await runJobs(unavailableReceipt,1)).processed,1);
  assert.equal((await query("SELECT count(*)::int AS n FROM delivery_jobs WHERE status='uncertain' AND next_at<=now()")).rows[0].n,1);
});

test('a managed tick advances an eligible reset replay alongside new mail and receipts',async()=>{
  await clearOutbox();
  const companyId=String((await query('SELECT id FROM companies LIMIT 1')).rows[0].id);
  const message={to:'recovery@claim.example.invalid',subject:'Fictional claim mail',text:'Fictional account notice'};
  const account=(await query<{id:string;email:string}>("SELECT id,email FROM auth_user WHERE email='security@example.test'")).rows[0];
  const previousTickSecret=process.env.JOB_TICK_SECRET;
  const aws=await startAwsFixture({autoAccept:false,emailResponses:[503]});
  try {
    process.env.JOB_TICK_SECRET='fixture-tick-secret-with-at-least-32-characters';
    await query('UPDATE auth_user SET email=$2 WHERE id=$1',[account.id,message.to]);
    await mockMail(aws,async()=>{
      assert.equal((await auth('request-password-reset',{email:message.to})).status,200);
      const reset=await queued(message.to,'Reset');
      assert.ok(reset.resetIdentifier);
      const retry=await state('reset:'+reset.resetIdentifier);
      assert.equal((await runJobs(fetch,1)).processed,1);
      const [initialRequest]=aws.emailRequests;
      assert.equal(initialRequest.key,'claim-'+retry.id);
      assert.equal(initialRequest.status,503);
      await query("UPDATE delivery_jobs SET next_at=now()-interval '4 minutes' WHERE id=$1 AND status='retry'",[retry.id]);
      const { templateOrigin: _templateOrigin, ...legacyMessage } = reset;
      const legacyKey=createHash('sha256').update(JSON.stringify(legacyMessage)).digest('hex');
      await query('UPDATE delivery_jobs SET event_key=$2 WHERE id=$1',[retry.id,legacyKey]);

      assert.equal((await auth('request-password-reset',{email:message.to})).status,200);
      const expiredReset=await queued(message.to,'Reset');
      assert.ok(expiredReset.resetIdentifier && expiredReset.resetIdentifier!==reset.resetIdentifier);
      const expiredResetJob=await state('reset:'+expiredReset.resetIdentifier);
      await query("UPDATE auth_verification SET expires_at=now()-interval '1 second' WHERE identifier=$1",[expiredReset.resetIdentifier]);
      await query("UPDATE delivery_jobs SET next_at=now()-interval '6 minutes' WHERE id=$1",[expiredResetJob.id]);
      const oldVersionJobs:string[]=[];
      const recipientBudget=createHash('sha256').update('auth:/api/auth/request-password-reset:'+message.to).digest('hex');
      for(let index=0;index<3;index++) {
        await query('DELETE FROM request_limits WHERE key=$1',[recipientBudget]);
        assert.equal((await auth('request-password-reset',{email:message.to})).status,200);
        const earlier=await queued(message.to,'Reset');
        assert.ok(earlier.resetIdentifier);
        await query("UPDATE auth_verification SET id=$2 WHERE identifier=$1",[earlier.resetIdentifier,randomUUID()+':retired-version']);
        oldVersionJobs.push((await state('reset:'+earlier.resetIdentifier)).id);
      }
      await query("UPDATE delivery_jobs SET next_at=now()-interval '4 minutes 30 seconds' WHERE id=ANY($1)",[oldVersionJobs]);
      const verificationEmail='backlogged-verification@example.test';
      await signup(verificationEmail);
      const {rows:[verificationAccount]}=await query<{id:string}>(
        'UPDATE auth_user SET email_verified=false WHERE email=$1 RETURNING id',[verificationEmail],
      );
      const verificationKeys=Array.from({length:9},()=>`verification:${randomUUID()}`);
      for(const key of verificationKeys){
        await query(`INSERT INTO auth_verification (id,identifier,value,expires_at)
          VALUES($1||':'||COALESCE((SELECT value FROM auth_verification WHERE identifier='password-version:'||$3),''),$2,$3,now()+interval '1 minute')`,
        [randomUUID(),key.slice('verification:'.length),verificationAccount.id]);
        await queueEmail({...message,to:verificationEmail,accountId:verificationAccount.id,
          verification:true,expiresAt:Date.now()+60_000},key);
      }
      const verificationJobs=(await query<{id:string}>("SELECT id FROM delivery_jobs WHERE event_key=ANY($1)",[verificationKeys])).rows.map(job=>job.id);
      assert.equal(verificationJobs.length,9);
      await query("UPDATE delivery_jobs SET next_at=now()-interval '5 minutes' WHERE id=ANY($1)",[verificationJobs]);
      await queueEmail(message,'account:receipt');
      await queueEmail({...message,accountId:randomUUID(),expiresAt:Date.now()-1000},'account:expired-replay');
      const receipt=await state('account:receipt'),expired=await state('account:expired-replay');
      await query(`UPDATE delivery_jobs SET status='queued',managed_phase='receipted',managed_request=$2,attempts=1,
        next_at=now()-interval '3 minutes' WHERE id=$1`,[receipt.id,preparedTestDelivery()]);
      await query(`UPDATE delivery_jobs SET status='retry',managed_phase='unknown',managed_request=$2,attempts=1
        WHERE id=$1`,[expired.id,preparedTestDelivery()]);
      for(let index=0;index<8;index++){
        await queueEmail({...message,to:'fixture@example.test'},'account:competing:'+index);
        await queueEmail({...message,to:'fixture@example.test'},'company:competing:'+index,undefined,companyId);
      }
      const receiptKey='claim-'+receipt.id;
      aws.receipts.set(receiptKey,{body:'',receipt:{status:'accepted',provider_message_id:'fixture-reconciled'}});
      const response=await tick(request('/api/jobs/tick',{},'','',{Authorization:'Bearer '+tickToken(true)}));
      assert.equal(response.status,200,await response.clone().text());
      assert.equal((await state('account:receipt')).status,'provider_accepted');
      assert.ok(aws.receiptReads.includes(receiptKey));
      const replay=aws.emailRequests.slice(1).find(({key})=>key===initialRequest.key);
      assert.equal(replay?.body,initialRequest.body);
      assert.equal((await state('reset:'+reset.resetIdentifier)).id,retry.id);
      assert.ok(!aws.emailRequests.some(({key})=>key==='claim-'+expiredResetJob.id));
      assert.ok(!aws.emailRequests.some(({key})=>oldVersionJobs.some(id=>key==='claim-'+id)));
      assert.ok(!aws.emailRequests.some(({key})=>key==='claim-'+expired.id));
      assert.ok((await query("SELECT id FROM delivery_jobs WHERE id=ANY($1) AND status='pending'",[verificationJobs])).rowCount);
      assert.ok((await query("SELECT id FROM delivery_jobs WHERE id=ANY($1) AND status='qa_blocked'",[verificationJobs])).rowCount);
      assert.ok((await query("SELECT id FROM delivery_jobs WHERE company_id=$1 AND status='qa_blocked'",[companyId])).rowCount);
    });
  } finally {
    if(previousTickSecret===undefined)delete process.env.JOB_TICK_SECRET;
    else process.env.JOB_TICK_SECRET=previousTickSecret;
    await query('UPDATE auth_user SET email=$2 WHERE id=$1',[account.id,account.email]);
  }
});

test('a managed tick sends setup enrollment ahead of revoked invitations and older account mail',async()=>{
  await clearOutbox();
  await query('DELETE FROM request_limits');
  const recipient='setup-enrollment@claim.example.invalid';
  const aws=await startAwsFixture({autoAccept:false});
  const previousTickSecret=process.env.JOB_TICK_SECRET;
  process.env.JOB_TICK_SECRET='fixture-tick-secret-with-at-least-32-characters';
  try {
    await mockMail(aws,async()=>{
      const admin=await signin('admin@example.test');
      const companyId=await createCompany(admin,'Enrollment delivery fixture');
      const formerInvitee='revoked-enrollment@claim.example.invalid';
      await mutate(admin,companyId,{action:'invite',email:formerInvitee,role:'employee'});
      const callbackURL=new URL((await queued(formerInvitee,'invitation')).text.split(' ').at(-1)!);
      assert.equal((await auth('sign-up/email',{email:formerInvitee,callbackURL:callbackURL.pathname+callbackURL.search})).status,200);
      const formerEnrollment=await queued(formerInvitee,'Verify');
      assert.equal((await readEnrollmentLink(formerInvitee,origin)).href,formerEnrollment.text.split(' ').at(-1));
      await mutate(admin,companyId,{action:'revokeInvitation',id:formerEnrollment.enrollmentInvitationId});
      const formerJob=await state('enrollment-invite:'+formerEnrollment.enrollmentIdentifier+':'+formerEnrollment.enrollmentInvitationId);
      await query("UPDATE delivery_jobs SET next_at=now()-interval '10 minutes' WHERE id=$1",[formerJob.id]);
      const response=await publisherSignup(recipient);
      assert.equal(response.status,200);
      const enrollment=await queued(recipient,'Verify');
      assert.ok(enrollment.enrollmentIdentifier);
      const enrollmentJob=await state('enrollment-setup:'+enrollment.enrollmentIdentifier);
      for(let index=0;index<9;index++) {
        await queueEmail({to:'account-backlog@example.test',subject:'Fictional reset',text:'Queue fixture'},'reset:fixture-'+index);
      }
      await query("UPDATE delivery_jobs SET next_at=now()-interval '5 minutes' WHERE event_key LIKE 'reset:fixture-%'");
      assert.equal((await tick(request('/api/jobs/tick',{},'','',{Authorization:'Bearer '+tickToken(true)}))).status,200);
      assert.ok(aws.emailRequests.some(({key})=>key==='claim-'+enrollmentJob.id));
      assert.ok(!aws.emailRequests.some(({key})=>key==='claim-'+formerJob.id));
      assert.ok((await query("SELECT id FROM delivery_jobs WHERE event_key LIKE 'reset:fixture-%' AND status='pending'")).rowCount);
    });
  } finally {
    if(previousTickSecret===undefined)delete process.env.JOB_TICK_SECRET;
    else process.env.JOB_TICK_SECRET=previousTickSecret;
    await aws.close();
  }
});

test('an authenticated tick stops polling overdue invitation receipts and still sends fresh mail',async()=>{
  const admin=await signup('receipt-expiry-admin@example.invalid');
  const companyId=await createCompany(admin,'Receipt reconciliation fixture');
  await clearOutbox();
  const emails=['old-unknown@example.invalid','old-accepted@example.invalid','fresh-invite@example.invalid'];
  for(const email of emails)await mutate(admin,companyId,{action:'invite',email,role:'employee'});
  const invitations=(await query<{id:string;email:string}>('SELECT id,email FROM invitations WHERE company_id=$1',[companyId])).rows;
  const oldKeys=emails.slice(0,2).map(email=>'invitation:'+invitations.find(invitation=>invitation.email===email)!.id);
  await query("UPDATE invitations SET expires_at=now()-interval '25 hours' WHERE company_id=$1 AND email=ANY($2)",[companyId,emails.slice(0,2)]);
  await query(`UPDATE delivery_jobs SET status='uncertain',managed_phase='unknown',managed_request=$2,
    attempts=1,next_at=now()-interval '5 minutes' WHERE event_key=ANY($1)`,[oldKeys,preparedTestDelivery()]);
  await query("UPDATE delivery_jobs SET status='queued',managed_phase='receipted' WHERE event_key=$1",[oldKeys[1]]);
  const oldJobs=await Promise.all(oldKeys.map(state));
  const previousTickSecret=process.env.JOB_TICK_SECRET;
  const aws=await startAwsFixture({autoAccept:false});
  try {
    process.env.JOB_TICK_SECRET='fixture-tick-secret-with-at-least-32-characters';
    await mockMail(aws,async()=>{
      for(let index=0;index<2;index++) {
        const response=await tick(request('/api/jobs/tick',{},'','',{Authorization:'Bearer '+tickToken(true)}));
        assert.equal(response.status,200);
      }
      assert.deepEqual(aws.emailRequests.flatMap(({recipients})=>recipients),[emails[2]]);
      assert.ok(oldJobs.every(job=>!aws.receiptReads.includes('claim-'+job.id)));
      const stopped=(await query('SELECT status,next_at::text AS next_at FROM delivery_jobs WHERE event_key=ANY($1)',[oldKeys])).rows;
      assert.deepEqual(stopped,[{status:'uncertain',next_at:'infinity'},{status:'uncertain',next_at:'infinity'}]);
    });
  } finally {
    if(previousTickSecret===undefined)delete process.env.JOB_TICK_SECRET;
    else process.env.JOB_TICK_SECRET=previousTickSecret;
    await clearOutbox();
  }
});

const due=(id:string)=>query('UPDATE delivery_jobs SET next_at=now() WHERE id=$1',[id]);
const workerRestart=()=>promisify(execFile)(process.execPath,[
  '--import','tsx','--input-type=module','-e',
  "const a=await import('./server/automation.ts');await a.runJobs();const d=await import('./db/client.ts');await d.getPool().end()",
],{cwd:process.cwd(),env:process.env,timeout:30000});
async function mockMail(aws:Awaited<ReturnType<typeof startAwsFixture>>,testFixture:()=>Promise<void>) {
  const environment={...aws.environment,NODE_ENV:'production'};
  const previous=Object.entries(environment).map(([key])=>[key,process.env[key]] as const);
  Object.assign(process.env,environment);
  try {await testFixture();}
  finally {
    for(const [key,value] of previous) {
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    await aws.close();
  }
}

test('durable queue preserves role/link checks, transaction rollback and legacy uncertain holds',async()=>{
  await clearOutbox();
  const message={to:'queued@example.test',subject:'Reset your password · Claim',text:'one-time-secret-test-link'};
  await assert.rejects(transaction(async client=>{await queueEmail(message,'rolled-back',client);throw new Error('rollback');}));
  assert.equal((await query('SELECT count(*)::int n FROM delivery_jobs')).rows[0].n,0);
  await Promise.all([queueEmail(message,'dedupe'),queueEmail(message,'dedupe')]);
  assert.equal((await query('SELECT count(*)::int n FROM delivery_jobs')).rows[0].n,1);
  assert.ok(!(await state('dedupe')).managed_request);
  await Promise.all([runJobs(),runJobs()]);
  assert.equal((await state('dedupe')).status,'qa_blocked');
  const companyId=String((await query('SELECT id FROM companies LIMIT 1')).rows[0].id);
  const legacy=await query<{id:string}>("INSERT INTO delivery_jobs (id,company_id,event_key,payload,status,attempts) VALUES ($1,$2,'legacy-direct',$3,'uncertain',1) RETURNING id",
    [randomUUID(),companyId,seal({...message,to:'legacy@example.invalid'})]);
  await mockMail(await startAwsFixture(),async()=>{
    await due(legacy.rows[0].id);
    const never:typeof fetch=async()=>{assert.fail('Legacy uncertainty must never make an API request');};
    assert.equal((await runJobs(never)).processed,0);
    assert.equal(await transaction(c=>retryDelivery(c,legacy.rows[0].id,companyId)),0);
    assert.equal((await state('legacy-direct')).status,'uncertain');
  });
  await queueEmail({...message,to:'restart@example.invalid'},'worker-restart');
  await workerRestart();
  assert.equal((await state('worker-restart')).status,'not_configured');
  const user=(await query("SELECT id,email FROM auth_user WHERE email='security@example.test'")).rows[0];
  await queueEmail({...message,to:String(user.email),accountId:String(user.id),expiresAt:Date.now()-1000},'expired-account-link');
  await queueEmail({...message,to:String(user.email),accountId:String(user.id),expiresAt:Date.now()+60000,resetIdentifier:'already-consumed'},'used-account-link');
  await runJobs();
  for(const event of ['expired-account-link','used-account-link'])assert.equal((await state(event)).status,'cancelled');
  assert.throws(()=>authenticateTick(new Request(origin+'/api/jobs/tick')));
});

test('queued report reminders submit only for recipients who retain access',async()=>{
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const ownerEmail='reminder-owner@example.invalid',reviewerEmail='reminder-reviewer@example.invalid';
  const ownerCookie=await signup(ownerEmail);
  await signup(reviewerEmail);
  const company=await createCompany(ownerCookie,'Reminder fixture');
  const owner=(await snapshot(ownerCookie,company)).people[0].id;
  const reviewer=randomUUID(),report=randomUUID();
  await query("INSERT INTO memberships(id,company_id,user_id,role) SELECT $1,$2,id,'manager' FROM auth_user WHERE email=$3",[reviewer,company,reviewerEmail]);
  await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision,due_date) VALUES($1,$2,$3,'Monthly expenses','EUR','submitted',1,current_date)",[report,company,owner]);
  await query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id) VALUES($1,$2,$3,1,'manager',$4)",[randomUUID(),company,report,reviewer]);
  await clearOutbox();
  await runTick();
  const jobs=(await query<{event_key:string;status:string;payload:string}>('SELECT event_key,status,payload FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2',[company,`report-due:${report}:%`])).rows;
  assert.deepEqual(jobs.map(job=>unseal(job.payload).to).sort(),[ownerEmail,reviewerEmail]);
  assert.ok(jobs.every(job=>job.status==='pending'));
  const reviewerEvent=jobs.find(job=>unseal(job.payload).to===reviewerEmail)!.event_key;
  await query("UPDATE delivery_jobs SET next_at=now()-interval '1 minute' WHERE event_key=$1",[reviewerEvent]);

  const aws=await startAwsFixture();
  await mockMail(aws,async()=>{
    let revocation!:ReturnType<typeof mutate>;
    let worker!:ReturnType<typeof runJobs>;
    await transaction(async c=>{
      const companyLock='SELECT id FROM companies WHERE id=$1 FOR UPDATE';
      await c.query(companyLock,[company]);
      revocation=mutate(ownerCookie,company,{action:'member',id:reviewer,role:'manager',active:false,version:1});
      let revocationWaiting=false;
      for(let n=0;n<100&&!revocationWaiting;n++){
        revocationWaiting=Boolean((await query(
          "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query=$1",[companyLock],
        )).rowCount);
        if(!revocationWaiting)await delay(10);
      }
      assert.ok(revocationWaiting,'The settings update is queued on the company row');
      worker=runJobs(fetch,1);
      let attemptReserved=false;
      for(let n=0;n<100&&!attemptReserved;n++){
        attemptReserved=(await state(reviewerEvent)).attempts===1;
        if(!attemptReserved)await delay(10);
      }
      assert.ok(attemptReserved,'The worker saved the attempt while company access was changing');
      assert.equal(aws.emailRequests.length,0);
    });
    await Promise.all([revocation,worker]);
    await runJobs();
    const denied=await state(reviewerEvent);
    const ownerEvent=jobs.find(job=>unseal(job.payload).to===ownerEmail)!.event_key;
    const allowed=await state(ownerEvent);
    assert.deepEqual([denied.status,denied.attempts,denied.managed_phase],['cancelled',1,'prepared']);
    assert.equal(allowed.status,'queued');
    await due(allowed.id);
    await runJobs();
    assert.equal((await state(ownerEvent)).status,'provider_accepted');
    assert.deepEqual(aws.emailRequests.map(request=>request.recipients),[[ownerEmail]]);
  });
});

test('queued comments and legacy approval notices respect current review access',async()=>{
  await query('DELETE FROM auth_rate_limit');
  await query('DELETE FROM request_limits');
  const ownerEmail='review-mail-owner@example.invalid';
  const ownerCookie=await signup(ownerEmail);
  const company=await createCompany(ownerCookie,'Review mail fixture');
  const owner=(await snapshot(ownerCookie,company)).people[0].id;
  const activeEmail='review-mail-active@example.invalid', formerEmail='review-mail-former@example.invalid';
  const retiredEmail='review-mail-retired@example.invalid', financeEmail='review-mail-finance@example.invalid';
  await signup(activeEmail);
  await signup(formerEmail);
  await signup(retiredEmail);
  await signup(financeEmail);
  async function addReviewer(email:string) {
    const id=randomUUID();
    await query("INSERT INTO memberships(id,company_id,user_id,role) SELECT $1,$2,id,'manager' FROM auth_user WHERE email=$3",[id,company,email]);
    return id;
  }
  async function assignment(reviewer:string,decision:string) {
    const id=randomUUID(),report=randomUUID();
    await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision) VALUES($1,$2,$3,'Monthly expenses','EUR','submitted',1)",[report,company,owner]);
    await query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id,decision) VALUES($1,$2,$3,1,'manager',$4,$5)",[id,company,report,reviewer,decision]);
    return {id,report};
  }
  const active=await addReviewer(activeEmail), former=await addReviewer(formerEmail);
  const retired=await addReviewer(retiredEmail), finance=await addReviewer(financeEmail);
  await mutate(ownerCookie,company,{action:'member',id:finance,role:'finance',active:true,version:1});
  const commented=await assignment(former,'pending');
  const current=await assignment(active,'pending'), revoked=await assignment(active,'revoked');
  const ownerDecision=await assignment(active,'changes_requested');
  const disabledDecision=await assignment(active,'changes_requested');
  await query("UPDATE expense_reports SET state='changes_requested' WHERE id=ANY($1::uuid[])",[[ownerDecision.report,disabledDecision.report]]);
  await query('UPDATE expense_reports SET owner_id=$1 WHERE company_id=$2 AND id=$3',[retired,company,disabledDecision.report]);
  const financeReport=await assignment(active,'approved');
  await query("UPDATE expense_reports SET state='finance_review' WHERE company_id=$1 AND id=$2",[company,financeReport.report]);
  const archivedApproval=await assignment(active,'approved');
  await query("UPDATE expense_reports SET state='archived' WHERE company_id=$1 AND id=$2",[company,archivedApproval.report]);
  await query(`
    INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id,decision)
    VALUES($1,$2,$3,1,'finance',$4,'approved')
  `,[randomUUID(),company,archivedApproval.report,finance]);
  const reminderReport=await assignment(former,'pending');
  const {rows:[reminderOwner]}=await query<{user_id:string}>('SELECT user_id FROM memberships WHERE id=$1',[owner]);
  await query(`INSERT INTO report_revisions (id,company_id,report_id,revision,snapshot,sha256,created_by)
    VALUES($1,$2,$3,1,'{}',$4,$5)`,[randomUUID(),company,reminderReport.report,
    createHash('sha256').update('{}').digest('hex'),reminderOwner.user_id]);
  await query("UPDATE expense_reports SET due_date='2030-01-03' WHERE company_id=$1 AND id=$2",[company,reminderReport.report]);
  await query("INSERT INTO report_due_reminders(company_id,report_id,due_date,reminder_days) VALUES($1,$2,'2030-01-03',7)",
    [company,reminderReport.report]);
  await clearOutbox();
  const comment=await createClaim(request('/api/claims',{action:'comment',reportId:commented.report,body:'I added the missing reference.'},ownerCookie,company));
  assert.equal(comment.status,201);
  const {commentId}=await comment.json();
  const commentEvent=`report-comment:${commentId}:${formerEmail}`;
  assert.equal((await state(commentEvent)).status,'pending');
  const legacyComment=async (report:string,to:string)=>{
    const id=randomUUID();
    await query('INSERT INTO report_comments(id,company_id,report_id,author_id,body) VALUES($1,$2,$3,$4,$5)',
      [id,company,report,to===ownerEmail?former:owner,'Earlier recorded comment']);
    const event=`report-comment:${id}:${to}`;
    await queueEmail({to,subject:'Comment on your Claim report',text:`Sign in: ${origin}/claims?id=${report}`},event,undefined,company);
    return event;
  };
  const legacyOwnerComment=await legacyComment(commented.report,ownerEmail);
  const legacyRevokedComment=await legacyComment(commented.report,formerEmail);

  await mutate(ownerCookie,company,{action:'member',id:former,role:'employee',active:true,version:1});
  await mutate(ownerCookie,company,{action:'member',id:retired,role:'employee',active:false,version:1});
  assert.equal((await snapshot(ownerCookie,company)).people.find((member:{id:string})=>member.id===former).active,true);

  for(const approval of [current,revoked]) {
    const payload=seal({to:activeEmail,subject:'A Claim report is ready for review',text:`Sign in to review it: ${origin}/claims?id=${approval.report}`});
    await query('INSERT INTO delivery_jobs(id,company_id,event_key,payload) VALUES($1,$2,$3,$4)',[randomUUID(),company,`approval:${approval.id}`,payload]);
  }
  const allowedOwnerEvent=`decision:${ownerDecision.report}:1:manager`;
  const disabledOwnerEvent=`decision:${disabledDecision.report}:1:manager`;
  for(const [event,to,report] of [[allowedOwnerEvent,ownerEmail,ownerDecision.report],[disabledOwnerEvent,retiredEmail,disabledDecision.report]]) {
    await queueEmail({to,subject:'Changes were requested on your Claim report',text:`Sign in to see feedback: ${origin}/claims?id=${report}`},event,undefined,company);
  }
  const archivedOwnerEvent=`decision:${archivedApproval.report}:1:finance`;
  await queueEmail({report:{id:archivedApproval.report,recipientId:owner},to:ownerEmail,
    subject:'Your Claim report was approved',text:`Sign in: ${origin}/claims?id=${archivedApproval.report}`},archivedOwnerEvent,undefined,company);
  const legacyFinance=`decision:${financeReport.report}:1:manager:${finance}`;
  const legacyStoppedFinance=`decision:${financeReport.report}:1:manager:${former}`;
  for (const [event,to] of [[legacyFinance,financeEmail],[legacyStoppedFinance,formerEmail]]) {
    await queueEmail({to,subject:'A Claim report is ready for finance review',text:`Sign in: ${origin}/claims?id=${financeReport.report}`},event,undefined,company);
  }
  const legacyOwnerReminder=`report-due:${reminderReport.report}:2030-01-03:7:${ownerEmail}`;
  const legacyRevokedReminder=`report-due:${reminderReport.report}:2030-01-03:7:${formerEmail}`;
  const {title:reminderTitle}=(await query('SELECT title FROM expense_reports WHERE company_id=$1 AND id=$2',[company,reminderReport.report])).rows[0];
  for (const [event,to] of [[legacyOwnerReminder,ownerEmail],[legacyRevokedReminder,formerEmail]]) {
    await queueEmail({to,subject:'Claim report due date reminder · '+reminderTitle,text:`Sign in: ${origin}/claims?id=${reminderReport.report}`},event,undefined,company);
  }
  const aws=await startAwsFixture();
  await mockMail(aws,async()=>{
    await runJobs();
    for(const event of [commentEvent,legacyRevokedComment,`approval:${revoked.id}`,disabledOwnerEvent,legacyStoppedFinance,legacyRevokedReminder]) {
      const row=await state(event);
      assert.deepEqual([row.status,row.attempts],['cancelled',0]);
    }
    const allowed=await state(`approval:${current.id}`);
    assert.equal(allowed.status,'queued');
    assert.equal((await state(allowedOwnerEvent)).status,'queued');
    const archivedNotice=await state(archivedOwnerEvent);
    assert.equal(archivedNotice.status,'queued');
    assert.equal(aws.emailRequests.filter(request=>request.key==='claim-'+archivedNotice.id).length,1);
    assert.equal((await state(legacyFinance)).status,'queued');
    assert.equal((await state(legacyOwnerReminder)).status,'queued');
    assert.equal((await state(legacyOwnerComment)).status,'queued');
    await due(allowed.id);
    await runJobs();
    assert.equal((await state(`approval:${current.id}`)).status,'provider_accepted');
    assert.deepEqual(aws.emailRequests.flatMap(request=>request.recipients).sort(),[activeEmail,financeEmail,ownerEmail,ownerEmail,ownerEmail,ownerEmail].sort());
  });
});

test('delivery cancels an unexpired reset link from an earlier password version',async()=>{
  await clearOutbox();
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const email='reset-delivery-version@example.test',cookie=await signup(email);
  const earlier=await requestReset(email);
  const changed=await auth('change-password',{currentPassword:password,newPassword:randomUUID()},cookie);
  assert.equal(changed.status,200);
  const current=await requestReset(email);
  assert.notEqual(earlier.identifier,current.identifier);

  const jobs=(await query<{id:string;payload:string}>("SELECT id,payload FROM delivery_jobs WHERE payload<>''")).rows;
  const earlierJob=jobs.find(job=>unseal(job.payload).resetIdentifier===earlier.identifier);
  const currentJob=jobs.find(job=>unseal(job.payload).resetIdentifier===current.identifier);
  assert.ok(earlierJob);
  assert.ok(currentJob);
  assert.equal((await query('SELECT id FROM auth_verification WHERE identifier=$1 AND expires_at>clock_timestamp()',[earlier.identifier])).rowCount,1);

  await runJobs();

  const deliveries=await query<{id:string;status:string}>('SELECT id,status FROM delivery_jobs WHERE id IN ($1,$2)',[earlierJob.id,currentJob.id]);
  assert.equal(deliveries.rows.find(job=>job.id===earlierJob.id)?.status,'cancelled');
  assert.equal(deliveries.rows.find(job=>job.id===currentJob.id)?.status,'qa_blocked');
});

test('signed 503 and lost responses replay exactly one managed key and body across restart and concurrent claims',async()=>{
  await clearOutbox();
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const owner=await signup('dispatch-admin@example.test');
  const company=await createCompany(owner,'Dispatch fixture');
  const recipient='invited-worker@example.invalid';
  await mutate(owner,company,{action:'invite',email:recipient,role:'employee'});
  const invite=await queued(recipient,'Your invitation');
  assert.equal(invite.templateOrigin,origin);
  const invitationId=String((await query('SELECT id FROM invitations WHERE company_id=$1 AND email=$2',[company,recipient])).rows[0].id);
  const event='invitation:'+invitationId;
  const aws=await startAwsFixture({emailResponses:[503,'lost'],autoAccept:false});
  await mockMail(aws,async()=>{
    const dispatch:typeof fetch=async(input,init)=>{
      const row=await state(event);
      assert.equal(row.status,'processing');
      assert.equal(row.managed_phase,'unknown');
      assert.ok(row.managed_request && !row.managed_request.includes(recipient));
      return fetch(input,init);
    };
    await Promise.all([runJobs(dispatch),runJobs(dispatch)]);
    const first=await state(event);
    assert.deepEqual([first.status,first.attempts,first.provider_id],['retry',1,null]);
    assert.equal(aws.emailRequests.length,1);
    assert.equal(aws.receipts.size,0);
    const wire=JSON.parse(aws.emailRequests[0].body);
    assert.deepEqual(wire.to,[recipient]);
    const action=invite.text.slice(invite.text.lastIndexOf(' ')+1);
    assert.match(wire.html,/Sign in or create an account with this email, verify it, then accept within 7 days/);
    assert.match(wire.text,/Sign in or create an account with this email, verify it, then accept within 7 days/);
    assert.ok(wire.html.includes(`href="${action}"`));
    assert.ok(wire.text.includes(action));
    await query('UPDATE companies SET name=$2 WHERE id=$1',[company,'Renamed company after first request']);
    await due(first.id);
    await workerRestart();
    assert.equal((await state(event)).status,'retry');
    assert.equal(aws.receipts.size,1,'Lost acknowledgement follows a saved job');
    // Model stale processing after a worker crash, then race two new processes.
    await query("UPDATE delivery_jobs SET status='processing',next_at=now()-interval '1 second' WHERE id=$1",[first.id]);
    await Promise.all([workerRestart(),workerRestart()]);
    const recovered=await state(event);
    assert.deepEqual([recovered.status,recovered.attempts,recovered.provider_id],['queued',3,null]);
    assert.equal(recovered.managed_request,first.managed_request);
    assert.deepEqual(aws.emailRequests.map(r=>r.status),[503,'lost',200]);
    assert.equal(new Set(aws.emailRequests.map(r=>r.key)).size,1);
    assert.equal(new Set(aws.emailRequests.map(r=>r.body)).size,1);
    const key=aws.emailRequests[0].key;
    const firstProviderId=aws.submitToSes(key,{acknowledge:false,retryAt:Math.floor(Date.now()/1000)+120});
    await due(first.id);
    await runJobs();
    assert.equal((await state(event)).status,'uncertain');
    assert.equal(await transaction(c=>retryDelivery(c,first.id,company)),0);

    // Model the separate backend behavior after the two-minute feedback window.
    aws.submitToSes(key,{acknowledge:false});
    aws.feedback(key,firstProviderId);
    await due(first.id);
    await workerRestart();
    assert.equal(aws.inbox.length,2,'Two SES copies are possible despite one managed job');
    assert.equal(aws.emailRequests.length,3,'Receipt polling never creates another POST');
    assert.equal(aws.receiptReads.length,2);
    const final=await state(event);
    assert.deepEqual([final.status,final.provider_id,final.attempts],['provider_accepted',firstProviderId,3]);
  });
});

for(const legacy of [false,true]) {
  test(`restoring a report due date requeues its unsent ${legacy?'legacy ':''}reminder exactly once`,async()=>{
    await query('DELETE FROM auth_rate_limit');
    await query('DELETE FROM request_limits');
    const email=`restored-reminder-owner-${legacy}@example.invalid`;
    const cookie=await signup(email);
    const company=await createCompany(cookie,'Restored reminder fixture');
    const owner=(await snapshot(cookie,company)).people[0].id;
    const report=randomUUID();
    const date=(await query<{day:string}>('SELECT (current_date+4)::text AS day')).rows[0].day;
    await query(`
      INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision,due_date)
      VALUES($1,$2,$3,'Restored reminder','EUR','submitted',1,$4)
    `,[report,company,owner,date]);
    await clearOutbox();
    const taggedEvent=`report-due:${report}:${date}:7:r1:${email}`;
    const event=legacy?`report-due:${report}:${date}:7:${email}`:taggedEvent;
    if(legacy){
      const {rows:[{user_id}]}=await query<{user_id:string}>('SELECT user_id FROM memberships WHERE id=$1',[owner]);
      await query(`INSERT INTO report_revisions (id,company_id,report_id,revision,snapshot,sha256,created_by)
        VALUES($1,$2,$3,1,'{}',$4,$5)`,[randomUUID(),company,report,createHash('sha256').update('{}').digest('hex'),user_id]);
    }
    const changeDate=async (dueDate:string)=>{
      const {version}=(await query('SELECT version FROM expense_reports WHERE company_id=$1 AND id=$2',[company,report])).rows[0];
      const response=await createClaim(request('/api/claims',{action:'dueDate',reportId:report,version,dueDate},cookie,company));
      assert.equal(response.status,200,await response.text());
    };
    const aws=await startAwsFixture();
    await mockMail(aws,async()=>{
      await runTick();
      if(legacy)await query('UPDATE delivery_jobs SET event_key=$2 WHERE event_key=$1',[taggedEvent,event]);
      const reminder=await state(event);
      assert.equal(reminder.status,'pending');
      const {payload}=(await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE id=$1',[reminder.id])).rows[0];
      const message=unseal(payload);
      assert.ok(message.text.includes(date));
      await query('UPDATE delivery_jobs SET payload=$2 WHERE id=$1',[reminder.id,seal({...message,
        text:'Your Claim report “Restored reminder” is due in 7 days.'})]);
      if(legacy){
        await changeDate('2099-01-15');
        await runJobs();
      } else {
        const prepared=sealRequest(JSON.stringify({to:[email],subject:'Restored reminder fixture',
          text:'Your Claim report is due in 7 days.',html:'<p>Your Claim report is due in 7 days.</p>'}));
        await query("UPDATE delivery_jobs SET attempts=4,managed_phase='prepared',managed_request=$2 WHERE id=$1",
          [reminder.id,prepared]);
        let processing:ReturnType<typeof runJobs>|undefined;
        await transaction(async client=>{
          await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[company]);
          processing=runJobs();
          for(let attempt=0;attempt<100&&(await state(event)).attempts!==5;attempt++){
            await new Promise(resolve=>setTimeout(resolve,10));
          }
          assert.equal((await state(event)).attempts,5);
          await client.query("UPDATE expense_reports SET due_date='2099-01-15' WHERE id=$1",[report]);
        });
        await processing;
      }
      assert.equal((await state(event)).status,'cancelled');
      assert.equal((await state(event)).attempts,legacy?0:4);
      await changeDate(date);
      await runTick();
      assert.equal((await state(event)).status,'pending');
      await runTick();
      await runTick();
      assert.equal((await state(event)).attempts,legacy?1:5);
      const sent=aws.emailRequests.filter(({key})=>key==='claim-'+reminder.id);
      assert.equal(sent.length,1);
      const wire=JSON.parse(sent[0].body);
      assert.ok(wire.text.includes(date));
      assert.ok(wire.html.includes(date));
      assert.doesNotMatch(wire.text,/due in 7 days/);
      if(legacy)assert.equal(await state(taggedEvent),undefined);
    });
  });
}

test('the worker skips stale report revisions and the scheduler queues the current reminder',async()=>{
  await query('DELETE FROM request_limits');
  const email='revised-reminder-owner@example.invalid';
  const cookie=await signup(email);
  const company=await createCompany(cookie,'Revised reminder fixture');
  const owner=(await snapshot(cookie,company)).people[0].id;
  const report=randomUUID();
  const date=(await query<{day:string}>('SELECT current_date::text AS day')).rows[0].day;
  await query(`INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision,due_date)
    VALUES($1,$2,$3,'First title','EUR','submitted',1,$4)`,[report,company,owner,date]);
  await clearOutbox();
  const oldEvent=`report-due:${report}:${date}:0:r1:${email}`;
  const currentEvent=`report-due:${report}:${date}:0:r2:${email}`;
  const aws=await startAwsFixture();
  try {
    await mockMail(aws,async()=>{
      await runTick();
      const old=(await state(oldEvent)).id;
      await query("UPDATE expense_reports SET revision=2,title='New title' WHERE company_id=$1 AND id=$2",[company,report]);
      await runJobs();
      assert.equal((await state(oldEvent)).status,'cancelled');
      await runTick();
      const current=(await state(currentEvent)).id;
      await runJobs();
      assert.ok(!aws.emailRequests.some(({key})=>key==='claim-'+old));
      const sent=aws.emailRequests.find(({key})=>key==='claim-'+current);
      assert.ok(sent?.body.includes('New title'));
      assert.ok(!sent.body.includes('First title'));
    });
  } finally { await aws.close(); }
});

test('legacy reminder jobs retain their receipt key across the revision migration',async()=>{
  await query('DELETE FROM request_limits');
  const email='legacy-reminder-owner@example.invalid';
  const cookie=await signup(email);
  const company=await createCompany(cookie,'Legacy reminder fixture');
  const owner=(await snapshot(cookie,company)).people[0].id;
  const reviewerEmail='legacy-reminder-reviewer@example.invalid', reviewerCookie=await signup(reviewerEmail);
  await mutate(cookie,company,{action:'invite',email:reviewerEmail,role:'manager'});
  const invitation=new URL((await queued(reviewerEmail,'invitation')).text.split(' ').at(-1)!).searchParams.get('token');
  assert.equal((await accept(request('/api/invitations/accept',{token:invitation},reviewerCookie))).status,200);
  const {rows:[{id:reviewer}]}=await query<{id:string}>(`SELECT m.id FROM memberships m JOIN auth_user u ON u.id=m.user_id
    WHERE m.company_id=$1 AND u.email=$2`,[company,reviewerEmail]);
  const {rows:[{user_id:userId}]}=await query<{user_id:string}>('SELECT user_id FROM memberships WHERE id=$1',[owner]);
  const {rows:[{day:date}]}=await query<{day:string}>('SELECT current_date::text AS day');
  const accepted=randomUUID(),superseded=randomUUID(),unknown=randomUUID(),ambiguous=randomUUID(),precise=randomUUID(),throttled=randomUUID(),overlap=randomUUID();
  const commonTime=new Date(Date.now()-60000).toISOString();
  const revision=async (report:string,number:number,age:string)=>query(`INSERT INTO report_revisions
    (id,company_id,report_id,revision,snapshot,sha256,created_by,created_at)
    VALUES($1,$2,$3,$4,'{}',$5,$6,now()-$7::interval)`,
    [randomUUID(),company,report,number,createHash('sha256').update('{}').digest('hex'),userId,age]);
  await clearOutbox();
  for(const report of [accepted,superseded,unknown,ambiguous,precise,throttled,overlap]){
    await query(`INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision,due_date)
      VALUES($1,$2,$3,'Same title','EUR','submitted',1,$4)`,[report,company,owner,date]);
    if(report===precise)await query(`INSERT INTO report_revisions(id,company_id,report_id,revision,snapshot,sha256,created_by,created_at)
      VALUES($1,$2,$3,1,'{}',$4,$5,$6::timestamptz+interval '0.0002 seconds')`,
      [randomUUID(),company,precise,createHash('sha256').update('{}').digest('hex'),userId,commonTime]);
    else if(report===ambiguous||report===throttled)await revision(report,1,'2 minutes');
    else if(report!==unknown)await revision(report,1,'5 minutes');
    await query(`INSERT INTO report_due_reminders(company_id,report_id,due_date,reminder_days,created_at)
      VALUES($1,$2,$3,0,now()-interval '3 minutes')`,[company,report,date]);
  }
  const key=(report:string)=>`report-due:${report}:${date}:0:${email}`;
  const message={to:email,subject:'Claim report due date reminder · Same title',text:'Fixture legacy reminder'};
  await queueEmail(message,key(throttled),undefined,company);
  const throttleGateway=await startAwsFixture({emailResponses:[429]});
  try { await mockMail(throttleGateway,async()=>{ await runJobs(); }); }
  finally { await throttleGateway.close(); }
  const throttledJob=await state(key(throttled));
  assert.deepEqual([throttledJob.status,throttledJob.managed_phase,throttledJob.attempts],['retry','prepared',1]);
  await query("UPDATE delivery_jobs SET created_at=now()-interval '3 minutes',next_at=now() WHERE id=$1",[throttledJob.id]);

  await queueEmail(message,key(accepted),undefined,company);
  await queueEmail(message,key(superseded),undefined,company);
  await queueEmail(message,key(ambiguous),undefined,company);
  await queueEmail(message,key(precise),undefined,company);
  const acceptedJob=await state(key(accepted)),supersededJob=await state(key(superseded)),ambiguousJob=await state(key(ambiguous));
  await query(`UPDATE delivery_jobs SET created_at=now()-interval '3 minutes' WHERE id=ANY($1)`,[[acceptedJob.id,supersededJob.id,ambiguousJob.id]]);
  await query("UPDATE delivery_jobs SET status='provider_accepted',attempts=1 WHERE id=$1",[acceptedJob.id]);
  await revision(accepted,2,'1 minute');
  await revision(superseded,2,'1 minute');
  await query('UPDATE expense_reports SET revision=2 WHERE company_id=$1 AND id=ANY($2::uuid[])',[company,[superseded,accepted]]);
  await query(`INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id,decision)
    VALUES($1,$2,$3,2,'manager',$4,'pending')`,[randomUUID(),company,accepted,reviewer]);
  const legacyReviewerKey=`report-due:${accepted}:${date}:0:${reviewerEmail}`;
  await queueEmail({...message,to:reviewerEmail},legacyReviewerKey,undefined,company);
  const legacyReviewer=await state(legacyReviewerKey);
  await query(`UPDATE delivery_jobs SET created_at=now()-interval '3 minutes',status='failed',attempts=5,
    managed_phase='prepared',managed_request=$2 WHERE id=$1`,[legacyReviewer.id,preparedTestDelivery()]);
  await query("UPDATE report_due_reminders SET created_at=$2::timestamptz+interval '0.0008 seconds' WHERE report_id=$1",[precise,commonTime]);
  await query("UPDATE delivery_jobs SET created_at=$2::timestamptz+interval '0.0008 seconds' WHERE event_key=$1",[key(precise),commonTime]);
  await transaction(async resubmission=>{
    await resubmission.query(`INSERT INTO report_revisions(id,company_id,report_id,revision,snapshot,sha256,created_by)
      VALUES($1,$2,$3,2,'{}',$4,$5)`,[randomUUID(),company,overlap,createHash('sha256').update('{}').digest('hex'),userId]);
    await resubmission.query("UPDATE expense_reports SET state='submitted',revision=2 WHERE id=$1",[overlap]);
    await resubmission.query(`INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id,decision)
      VALUES($1,$2,$3,2,'manager',$4,'pending')`,[randomUUID(),company,overlap,reviewer]);
    // The old scheduler sees revision 1 while revision 2 has an earlier transaction timestamp.
    assert.equal((await query('SELECT revision FROM expense_reports WHERE id=$1',[overlap])).rows[0].revision,1);
    await queueEmail(message,key(overlap),undefined,company);
  });
  const overlapJob=await state(key(overlap));
  await query("UPDATE delivery_jobs SET status='processing',managed_phase='prepared',managed_request=$2,next_at=now()+interval '5 minutes' WHERE id=$1",
    [supersededJob.id,preparedTestDelivery()]);
  const aws=await startAwsFixture();
  try {
    await mockMail(aws,async()=>{
      const {rows:earlierReports}=await query<{id:string}>(`INSERT INTO expense_reports
        (id,company_id,owner_id,title,currency,state,revision,due_date)
        SELECT gen_random_uuid(),$1,$2,'Earlier fixture report','EUR','submitted',1,$3::date-1
        FROM generate_series(1,21) RETURNING id`,[company,owner,date]);
      const markerRevision=async (report:string)=>(await query<{report_revision:number}>(`SELECT report_revision
        FROM report_due_reminders WHERE company_id=$1 AND report_id=$2 AND due_date=$3 AND reminder_days=0`,[company,report,date])).rows[0]?.report_revision;
      await runManagedTick();
      assert.equal(await markerRevision(accepted),0,'The legacy marker survives when the report is outside the managed batch');
      const earlierIds=earlierReports.map(row=>row.id);
      await transaction(async client=>{
        const jobFilter="company_id=$1 AND split_part(event_key,':',2)=ANY($2::text[])";
        await client.query(`DELETE FROM delivery_attempts WHERE job_id IN (SELECT id FROM delivery_jobs WHERE ${jobFilter})`,[company,earlierIds]);
        await client.query(`DELETE FROM delivery_jobs WHERE ${jobFilter}`,[company,earlierIds]);
        await client.query('DELETE FROM report_due_reminders WHERE company_id=$1 AND report_id=ANY($2::uuid[])',[company,earlierIds]);
        await client.query('DELETE FROM expense_reports WHERE company_id=$1 AND id=ANY($2::uuid[])',[company,earlierIds]);
      });

      await runManagedTick();
      assert.equal(await markerRevision(superseded),0,'A report with an in-flight legacy job waits for its outcome');
      await due(supersededJob.id);
      await runTick();
      assert.equal((await state(key(accepted))).id,acceptedJob.id);
      assert.equal((await state(legacyReviewerKey)).status,'failed');
      assert.equal((await state(key(superseded))).status,'cancelled');
      assert.equal((await state(key(ambiguous))).status,'cancelled');
      assert.equal((await state(key(throttled))).status,'cancelled');
      const preciseJob=await state(key(precise));
      assert.equal(aws.emailRequests.filter(({key})=>key==='claim-'+preciseJob.id).length,1);
      for(const report of [accepted,unknown,precise]){
        assert.equal((await query("SELECT id FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2",
          [company,`report-due:${report}:${date}:0:r%:`+email])).rowCount,0);
      }
      const current=(await state(`report-due:${superseded}:${date}:0:r2:${email}`)).id;
      const replacement=(await state(`report-due:${ambiguous}:${date}:0:r1:${email}`)).id;
      const throttledReplacement=(await state(`report-due:${throttled}:${date}:0:r1:${email}`)).id;
      const reviewerReplacement=(await state(`report-due:${accepted}:${date}:0:r2:${reviewerEmail}`)).id;
      assert.equal((await state(key(overlap))).status,'cancelled');
      const overlapRecipients=await query<{event_key:string}>(
        'SELECT event_key FROM delivery_jobs WHERE company_id=$1 AND starts_with(event_key,$2) ORDER BY event_key',
        [company,`report-due:${overlap}:${date}:0:r2:`]);
      assert.deepEqual(overlapRecipients.rows.map(row=>row.event_key.split(':').at(-1)),[email,reviewerEmail].sort());
      await runJobs();
      assert.equal(aws.emailRequests.filter(({key})=>key==='claim-'+current).length,1);
      assert.equal(aws.emailRequests.filter(({key})=>key==='claim-'+replacement).length,1);
      assert.equal(aws.emailRequests.filter(({key})=>key==='claim-'+throttledReplacement).length,1);
      assert.equal(aws.emailRequests.filter(({key})=>key==='claim-'+reviewerReplacement).length,1);
      const oldKeys=[acceptedJob.id,supersededJob.id,ambiguousJob.id,throttledJob.id,legacyReviewer.id,overlapJob.id].map(id=>'claim-'+id);
      assert.ok(aws.emailRequests.every(({key})=>!oldKeys.includes(key)));
    });
  } finally { await aws.close(); }
});

test('definite HTTP 429 retries recover or hit the cap, and terminal receipt states remain distinct',async()=>{
  await clearOutbox();
  const companyId=String((await query('SELECT id FROM companies LIMIT 1')).rows[0].id);
  const aws=await startAwsFixture({emailResponses:[429,202,429,429,429,429,429],autoAccept:false});
  await mockMail(aws,async()=>{
    const message={to:'throttled@claim.example.invalid',subject:'429 fixture',text:'Fictional receipt notice'};
    await queueEmail(message,'recover-throttle',undefined,companyId);
    await runJobs();
    const recovering=await state('recover-throttle');
    assert.deepEqual([recovering.status,recovering.managed_phase,recovering.attempts],['retry','prepared',1]);
    assert.equal((await runJobs()).processed,0);
    await due(recovering.id);await runJobs();
    assert.equal((await state('recover-throttle')).status,'queued');
    assert.equal(aws.emailRequests[0].key,aws.emailRequests[1].key);
    assert.equal(aws.emailRequests[0].body,aws.emailRequests[1].body);
    const id=aws.submitToSes(aws.emailRequests[0].key);
    await due(recovering.id);await runJobs();
    assert.equal((await state('recover-throttle')).provider_id,id);
    await queueEmail(message,'cap-throttle',undefined,companyId);
    for(let i=1;i<=5;i++){
      await runJobs();
      const capped=await state('cap-throttle');
      assert.equal(capped.attempts,i);assert.equal(capped.status,i===5?'failed':'retry');
      await due(capped.id);
    }
    const capped=await state('cap-throttle');
    assert.equal(await transaction(c=>retryDelivery(c,capped.id,companyId)),0);
    assert.equal((await runJobs()).processed,0);
    assert.deepEqual(aws.emailRequests.map(r=>r.status),[429,202,429,429,429,429,429]);

    for(const status of ['rejected','expired']){
      await queueEmail(message,status,undefined,companyId);await runJobs();
      const job=await state(status), key='claim-'+job.id;
      aws.receipts.get(key).receipt={status,error_code:'MessageRejected'};
      await due(job.id);await runJobs();
      assert.equal((await state(status)).status,status);
      assert.equal(await transaction(c=>retryDelivery(c,job.id,companyId)),0);
    }
    await queueEmail(message,'retry-control',undefined,companyId);
    const manual=await state('retry-control');
    await query("UPDATE delivery_jobs SET status='not_configured' WHERE id=$1",[manual.id]);
    assert.equal(await transaction(c=>retryDelivery(c,manual.id,'00000000-0000-0000-0000-000000000000')),0);
    assert.equal(await transaction(c=>retryDelivery(c,manual.id,companyId)),1);
    const saved=process.env.JOB_TICK_SECRET;
    try {
      process.env.JOB_TICK_SECRET='short';assert.throws(()=>authenticateTick(new Request(origin+'/api/jobs/tick')));
      process.env.JOB_TICK_SECRET='isolated-tick-secret-at-least-32-characters';
      assert.throws(()=>authenticateTick(new Request(origin+'/api/jobs/tick',{headers:{authorization:'Bearer wrong'}})));
      assert.doesNotThrow(()=>authenticateTick(new Request(origin+'/api/jobs/tick',{headers:{authorization:`Bearer ${process.env.JOB_TICK_SECRET}`}})));
    } finally {if(saved===undefined)delete process.env.JOB_TICK_SECRET;else process.env.JOB_TICK_SECRET=saved;}
  });
});

test('signup completion limits apply to the email proven by the enrollment link',async()=>{
  const limitedEmail='limited-enrollment@example.test', unrelatedEmail='unrelated-enrollment@example.test';
  for(const email of [limitedEmail,unrelatedEmail])assert.equal((await auth('sign-up/email',{email})).status,200);
  const limitedToken=await enrollmentToken(limitedEmail), unrelatedToken=await enrollmentToken(unrelatedEmail);
  assert.ok(limitedToken);
  assert.ok(unrelatedToken);
  const path='auth:/api/auth/complete-sign-up';
  const keys=[path,path+':',path+':'+limitedEmail].map(key=>createHash('sha256').update(key).digest('hex'));
  try {
    for(const [index,key] of keys.entries()) {
      await query("INSERT INTO request_limits (key,count,expires_at) VALUES ($1,$2,now()+interval '1 minute')",[key,index===0?400:40]);
    }
    const form={name:'Mailbox Holder',password:randomUUID()};
    assert.equal((await auth('complete-sign-up',{...form,token:randomUUID(),email:unrelatedEmail})).status,400);
    assert.equal((await auth('complete-sign-up',{...form,token:limitedToken,email:unrelatedEmail})).status,429);
    assert.equal((await query('SELECT id FROM auth_verification WHERE value=$1',[limitedEmail])).rowCount,1);
    const completion=await auth('complete-sign-up',{...form,token:unrelatedToken,email:unrelatedEmail});
    assert.equal(completion.status,200);
    assert.ok(cookies(completion));
    assert.equal((await completion.json()).user.email,unrelatedEmail);
  } finally {
    await query('DELETE FROM request_limits WHERE key=ANY($1::text[])',[keys]);
  }
});

test('verification survives repeated opens and recovery failures without keeping the old session',async context=>{
  const id=randomUUID(), email='recover-enrollment@example.test', oldPassword=randomUUID(), newPassword=randomUUID();
  await transaction(async client=>{
    await client.query('INSERT INTO auth_user (id,name,email) VALUES ($1,$2,$3)',[id,'Existing profile',email]);
    await client.query("INSERT INTO auth_account (id,user_id,account_id,provider_id,password) VALUES ($1,$2,$2,'credential',$3)",[randomUUID(),id,await hashPassword(oldPassword)]);
  });
  const oldCookie=await signin(email,oldPassword);
  const before=await (await auth('get-session',undefined,oldCookie)).json();
  assert.equal(before.user.id,id);
  assert.equal(before.user.emailVerified,false);
  const adminCookie=await signup('recovery-inviter@example.test');
  const company=await createCompany(adminCookie,'Recovered account invitation');
  await mutate(adminCookie,company,{action:'invite',email,role:'employee'});
  const invitation=new URL((await queued(email,'invitation')).text.split(' ').at(-1)!);
  const inviteToken=invitation.searchParams.get('token');
  assert.ok(inviteToken);
  assert.equal((await accept(request('/api/invitations/accept',{token:inviteToken},oldCookie))).status,403);
  assert.equal((await query('SELECT id FROM memberships WHERE company_id=$1 AND user_id=$2',[company,id])).rowCount,0);

  const callbackURL=origin+'/setup';
  assert.equal((await auth('send-verification-email',{email,callbackURL},oldCookie)).status,200);
  const verificationURL=new URL((await queued(email,'Verify')).text.split(' ').at(-1)!);
  assert.equal(verificationURL.pathname,'/api/auth/verify-email');
  const verification=await authGET(new Request(verificationURL));
  assert.equal(verification.status,302);
  assert.equal(cookies(verification),'');
  const enrollmentURL=new URL(verification.headers.get('location')!);
  assert.equal(enrollmentURL.origin,origin);
  assert.equal(enrollmentURL.pathname,'/sign-up');
  assert.equal(enrollmentURL.searchParams.get('next'),'/setup');
  const token=enrollmentURL.searchParams.get('token');
  assert.ok(token);
  const reopened=await authGET(new Request(verificationURL));
  assert.equal(reopened.status,302);
  assert.equal(reopened.headers.get('location'),enrollmentURL.href);
  assert.equal(cookies(reopened),'');
  assert.equal((await (await auth('get-session',undefined,oldCookie)).json()).user.emailVerified,false);

  const form={token,email,name:'Recovered profile',password:newPassword};
  const provider=tenantAuth();
  const failedRevocation=context.mock.method(provider,'revokeRefreshTokens',async()=>{
    throw new Error('Fixture revocation failed');
  });
  try {
    const failure=await auth('complete-sign-up',form);
    assert.equal(failure.status,503);
    assert.equal(cookies(failure),'');
    assert.equal(failedRevocation.mock.callCount(),1);
    assert.equal((await provider.getUser(id)).emailVerified,false);
    assert.equal((await query('SELECT id FROM auth_session WHERE user_id=$1',[id])).rowCount,0);
    assert.equal(await (await auth('get-session',undefined,oldCookie)).json(),null);
    assert.equal((await auth('sign-in/email',{email,password:oldPassword})).status,401);
    assert.equal((await auth('sign-in/email',{email,password:newPassword})).status,401);
    assert.equal((await query('SELECT email_verified FROM auth_user WHERE id=$1',[id])).rows[0].email_verified,false);
    assert.equal((await authGET(new Request(verificationURL))).headers.get('location'),enrollmentURL.href);
  } finally {failedRevocation.mock.restore();}

  const completion=await auth('complete-sign-up',form);
  assert.equal(completion.status,200);
  const newCookie=cookies(completion);
  assert.ok(newCookie);
  const recovered=await (await auth('get-session',undefined,newCookie)).json();
  assert.equal(recovered.user.id,id);
  assert.equal(recovered.user.emailVerified,true);
  assert.equal(recovered.user.name,'Recovered profile');
  assert.equal((await provider.getUser(id)).emailVerified,false);
  assert.equal(await (await auth('get-session',undefined,oldCookie)).json(),null);
  assert.equal((await accept(request('/api/invitations/accept',{token:inviteToken},newCookie))).status,200);
  assert.equal((await authGET(new Request(verificationURL))).status,400);
  assert.equal((await auth('sign-in/email',{email,password:oldPassword})).status,401);
  assert.ok(await signin(email,newPassword));
});

test('verification and enrollment require a link issued for the current password version',async()=>{
  await clearOutbox();
  const id=randomUUID(),email='enrollment-current-version@example.invalid';
  const newPassword=randomUUID();
  await tenantAuth().createUser({uid:id,email,password,emailVerified:false});
  await transaction(async client=>{
    await client.query('INSERT INTO auth_user (id,name,email) VALUES ($1,$2,$3)',[id,'Version fixture',email]);
    await client.query("INSERT INTO auth_account (id,user_id,account_id,provider_id) VALUES ($1,$2,$2,'neander-identity')",[randomUUID(),id]);
  });
  const active=await signin(email);
  const sendVerification=async (cookie:string)=>{
    assert.equal((await auth('send-verification-email',{email},cookie)).status,200);
    return new URL((await queued(email,'Verify')).text.split(' ').at(-1)!);
  };
  const old=await sendVerification(active);
  assert.equal((await auth('sign-up/email',{email})).status,200);
  const staleEnrollment=await enrollmentToken(email);
  const enrollmentJob=(token:string)=>'enrollment:'+createHash('sha256').update('complete-sign-up:'+token).digest('base64url')
    +':'+createHash('sha256').update('public-enrollment:'+email).digest('base64url');
  const changed=await auth('change-password',{currentPassword:password,newPassword},active);
  assert.equal(changed.status,200);
  assert.equal((await authGET(new Request(old))).status,400);
  const current=await signin(email,newPassword);
  const fresh=await sendVerification(current);
  assert.notEqual(fresh.href,old.href);
  const verificationJob=(url:URL)=>'verification:'+
    createHash('sha256').update('verify-email:'+url.searchParams.get('token')).digest('base64url');
  const aws=await startAwsFixture();
  try {
    await mockMail(aws,async()=>{
      await runJobs();
      assert.equal((await state(verificationJob(old))).status,'cancelled');
      assert.equal((await state(verificationJob(fresh))).status,'queued');
      assert.deepEqual(aws.emailRequests.map(({recipients})=>recipients),[[email]]);
    });
  } finally {await aws.close();}
  const verified=await authGET(new Request(fresh));
  assert.equal(verified.status,302);
  assert.ok(staleEnrollment);
  await query("UPDATE delivery_jobs SET created_at=now()-interval '2 minutes' WHERE event_key=$1",[enrollmentJob(staleEnrollment)]);
  assert.equal((await auth('sign-up/email',{email})).status,200);
  const token=await enrollmentToken(email);
  assert.ok(staleEnrollment&&token&&staleEnrollment!==token);
  await runJobs();
  assert.equal((await state(enrollmentJob(staleEnrollment))).status,'cancelled');
  const completed=await auth('complete-sign-up',{token,email,name:'Version fixture',password:randomUUID()});
  assert.equal(completed.status,200);
  assert.equal((await (await auth('get-session',undefined,cookies(completed))).json()).user.emailVerified,true);
});

test('enrollment from a legacy verification link expires at the original deadline',async context=>{
  const id=randomUUID(),email='legacy-enrollment@example.test';
  await query('INSERT INTO auth_user (id,name,email) VALUES ($1,$2,$3)',[id,'Existing profile',email]);

  const secret=process.env.BETTER_AUTH_SECRET;
  assert.ok(secret);
  const exp=Math.floor(Date.now()/1000)-60;
  const header=Buffer.from(JSON.stringify({alg:'HS256'})).toString('base64url');
  const payload=Buffer.from(JSON.stringify({email,userId:id,iat:exp-3600,exp})).toString('base64url');
  const signed=`${header}.${payload}`;
  const legacyToken=`${signed}.${createHmac('sha256',secret).update(signed).digest('base64url')}`;

  // Set the application clock before the deadline for the exchange. PostgreSQL stays on wall time.
  context.mock.timers.enable({apis:['Date'],now:(exp-60)*1000});
  let verification:Response;
  try {verification=await auth(`verify-email?token=${legacyToken}`);}
  finally {context.mock.timers.reset();}
  assert.equal(verification.status,302);
  assert.equal(cookies(verification),'');
  const enrollmentURL=new URL(verification.headers.get('location')!);
  assert.equal(enrollmentURL.pathname,'/sign-up');
  const token=enrollmentURL.searchParams.get('token');
  assert.ok(token);
  const {rows}=await query<{expires_at:Date}>('SELECT expires_at FROM auth_verification WHERE value=$1',[email]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].expires_at.getTime(),exp*1000);

  const completion=await auth('complete-sign-up',{token,email,name:'Updated profile',password:randomUUID()});
  assert.equal(completion.status,400);
  assert.equal(cookies(completion),'');
  assert.deepEqual((await query('SELECT name,email_verified FROM auth_user WHERE id=$1',[id])).rows,
    [{name:'Existing profile',email_verified:false}]);
});

test('only the mailbox holder chooses credentials and receives the first session',async()=>{
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const saved=process.env.EMAIL_OUTBOX_KEY;process.env.EMAIL_OUTBOX_KEY='A'.repeat(43);
  try {
    const email='enrollment@example.test', otherPassword=randomUUID(), ownerPassword=randomUUID();
    const pending=await auth('sign-up/email',{email,name:'Unconfirmed name',password:otherPassword});
    assert.equal(pending.status,200);
    assert.equal(cookies(pending),'');
    assert.deepEqual(await pending.json(),{success:true});
    assert.equal((await query('SELECT id FROM auth_user WHERE email=$1',[email])).rowCount,0);
    const provider=tenantAuth();
    await assert.rejects(provider.getUserByEmail(email),{code:'auth/user-not-found'});
    assert.equal((await auth('sign-in/email',{email,password:otherPassword})).status,401);
    const token=await enrollmentToken(email);
    const repeated=await auth('sign-up/email',{email});
    assert.equal(repeated.status,200);
    assert.equal(cookies(repeated),'');
    assert.equal((await query(`
      SELECT j.id FROM auth_verification v JOIN delivery_jobs j ON (j.event_key='enrollment:'||v.identifier OR j.event_key LIKE 'enrollment:'||v.identifier||':%')
      WHERE v.value=$1`,[email])).rowCount,1);
    assert.equal((await auth('complete-sign-up',{email,name:'Mailbox Holder',password:ownerPassword})).status,400);
    const mismatch=await auth('complete-sign-up',{token,email:'different@example.test',name:'Mailbox Holder',password:ownerPassword});
    assert.equal(mismatch.status,400);
    assert.equal(cookies(mismatch),'');
    const completed=await auth('complete-sign-up',{token,email,name:'Mailbox Holder',password:ownerPassword});
    assert.equal(completed.status,200);
    const cookie=cookies(completed);assert.ok(cookie);
    const {user}=await (await auth('get-session',undefined,cookie)).json();
    assert.equal(user.emailVerified,true);
    assert.equal(user.name,'Mailbox Holder');
    assert.equal((await provider.getUserByEmail(email)).emailVerified,true);
    assert.equal((await auth('sign-in/email',{email,password:otherPassword})).status,401);
    assert.ok(await signin(email,ownerPassword));
    assert.equal((await auth('complete-sign-up',{token,email,name:'Mailbox Holder',password:ownerPassword})).status,400);
  } finally {process.env.EMAIL_OUTBOX_KEY=saved;}
});

test('signup requires a queued email while invitations and password reset record enqueue failures',async()=>{
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const admin=(await query("SELECT u.email,m.company_id FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.role='admin' AND m.active AND u.email='outsider@example.test'")).rows[0];
  const cookie=await signin(String(admin.email));
  const saved=process.env.EMAIL_OUTBOX_KEY;process.env.EMAIL_OUTBOX_KEY='invalid';
  const email='queue-failure@example.test';
  try {
    const failedBeforeSignup=Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n);
    const result=await auth('sign-up/email',{email});
    assert.equal(result.status,503);
    assert.match((await result.json()).error,/could not queue your signup email/i);
    assert.equal(cookies(result),'');
    assert.equal((await query('SELECT id FROM auth_verification WHERE value=$1',[email])).rowCount,0);
    assert.equal(Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n),failedBeforeSignup+1);
    const invitation=await update(request('/api/settings',{action:'invite',email:'rollback-invite@example.test',role:'employee'},cookie,String(admin.company_id)));
    assert.equal(invitation.status,200);
    assert.equal((await query("SELECT count(*)::int n FROM invitations WHERE email='rollback-invite@example.test'")).rows[0].n,1);
    assert.ok((await snapshot(cookie,String(admin.company_id))).deliveries.some((job:{status:string})=>job.status==='failed'));
    const before=Number((await query('SELECT count(*)::int n FROM auth_verification WHERE value=(SELECT id FROM auth_user WHERE email=$1)',[admin.email])).rows[0].n);
    const failedBeforeReset=Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n);
    assert.equal((await auth('request-password-reset',{email:admin.email})).status,200);
    assert.ok(Number((await query('SELECT count(*)::int n FROM auth_verification WHERE value=(SELECT id FROM auth_user WHERE email=$1)',[admin.email])).rows[0].n)>before);
    assert.ok(Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n)>failedBeforeReset);
  } finally {process.env.EMAIL_OUTBOX_KEY=saved;}
  const retry=await auth('sign-up/email',{email});
  assert.equal(retry.status,200);
  assert.ok(await enrollmentToken(email));
});

test('unresolved enrollment receipts release admission when their reservation expires',async context=>{
  await clearOutbox();
  await query('DELETE FROM request_limits');
  context.after(clearOutbox);
  for(let index=0;index<16;index++){
    const email=`held-receipt-${index}@example.test`;
    assert.equal((await auth('sign-up/email',{email})).status,200);
  }
  await query(`UPDATE delivery_jobs SET status='uncertain',managed_phase='unknown',managed_request=$1
    WHERE starts_with(event_key,'enrollment:')`,[preparedTestDelivery()]);
  const next='next-after-held-receipts@example.test';
  assert.equal((await auth('sign-up/email',{email:next})).status,503);
  assert.equal((await query('SELECT id FROM auth_verification WHERE value=$1',[next])).rowCount,0);
  await query("UPDATE delivery_jobs SET created_at=now()-interval '61 minutes' WHERE starts_with(event_key,'enrollment:')");
  assert.equal((await auth('sign-up/email',{email:next})).status,200);
  assert.ok(await enrollmentToken(next));
  assert.equal((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='uncertain'")).rows[0].n,16);
});

test('hosted signup keeps synthetic addresses out of the public mail reservation budget',async context=>{
  await clearOutbox();
  await query('DELETE FROM request_limits');
  const saved=process.env.BETTER_AUTH_URL;
  const hostedOrigin='https://claim.example.invalid';
  process.env.BETTER_AUTH_URL=hostedOrigin;
  context.after(async()=>{
    if(saved===undefined)delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL=saved;
    await clearOutbox();
  });
  const signupAtHostedOrigin=(email:string)=>authPOST(new Request(hostedOrigin+'/api/auth/sign-up/email',{
    method:'POST',headers:{Origin:hostedOrigin,'Content-Type':'application/json'},body:JSON.stringify({email}),
  }));
  for(let index=0;index<17;index++){
    const reserved=['test','invalid','localhost','example'][index%4];
    const response=await signupAtHostedOrigin(`blocked-recipient-${index}@mail.${reserved}`);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{success:true});
  }
  assert.equal((await query("SELECT id FROM delivery_jobs WHERE starts_with(event_key,'enrollment:')")).rowCount,0);
  const delivery='deliverable-on-hosted-signup@claim.example.org';
  assert.equal((await signupAtHostedOrigin(delivery)).status,200);
  assert.ok(await enrollmentToken(delivery));
});

test('public enrollment reserves a managed dispatch slot below its sustained admission limit',async context=>{
  await clearOutbox();
  await query('DELETE FROM request_limits');
  context.after(clearOutbox);
  const admitted:string[]=[];
  for(const count of [16,12]){
    for(let index=0;index<count;index++){
      const email=`reserved-window-${admitted.length}@example.invalid`;
      assert.equal((await auth('sign-up/email',{email})).status,200);
      admitted.push(email);
    }
    await query("UPDATE delivery_jobs SET created_at=created_at-interval '2 minutes' WHERE starts_with(event_key,'enrollment:')");
  }
  const waiting='reserved-window-waiting@example.invalid';
  assert.equal((await auth('sign-up/email',{email:waiting})).status,503);
  assert.equal((await query('SELECT id FROM auth_verification WHERE value=$1',[waiting])).rowCount,0);
  await query("UPDATE auth_verification SET expires_at=now()-interval '1 second' WHERE value=$1",[admitted[0]]);
  const aws=await startAwsFixture({emailResponses:[429]});
  try {
    await mockMail(aws,async()=>{
      await runJobs(fetch,1,'public-enrollment');
      const initial=aws.emailRequests.find(row=>row.recipients.includes(admitted[1]));
      assert.equal(initial?.status,429);
      await query("UPDATE delivery_jobs SET next_at=now() WHERE status='retry' AND starts_with(event_key,'enrollment:')");
      for(let index=0;index<10;index++){
        await queueEmail({to:`competing-mail-${index}@example.invalid`,subject:'Fictional fixture',text:'Fictional enrollment capacity fixture'},
          `competing-mail:${index}`);
      }
      await runManagedTick();
      assert.ok(aws.emailRequests.some(row=>row.recipients.includes(admitted[1])&&row.key===initial?.key&&row.status===202));
      assert.ok(aws.emailRequests.every(row=>!row.recipients.includes(admitted[0])));
    });
  } finally { await aws.close(); }
  assert.equal((await auth('sign-up/email',{email:waiting})).status,503);
});

test('deferred enrollment keeps password reset and invitation delivery available',async()=>{
  await query('DELETE FROM auth_rate_limit');
  await query('DELETE FROM request_limits');
  await clearOutbox();
  try {
    const ownerEmail='backlog-owner@example.invalid', inviteEmail='backlog-invite@example.invalid';
    const owner=await signup(ownerEmail);
    const company=await createCompany(owner,'Delivery backlog fixture');
    await clearOutbox();
    for(let index=0;index<16;index++){
      const email=`enrollment-fixture-${index}@example.invalid`;
      assert.equal((await auth('sign-up/email',{email})).status,200);
    }

    const waiting='waiting-enrollment@example.invalid';
    const deferred=await auth('sign-up/email',{email:waiting});
    assert.equal(deferred.status,503);
    assert.equal(cookies(deferred),'');
    assert.equal((await query('SELECT id FROM auth_verification WHERE value=$1',[waiting])).rowCount,0);

    assert.equal((await auth('request-password-reset',{email:ownerEmail})).status,200);
    await mutate(owner,company,{action:'invite',email:inviteEmail,role:'employee'});
    const invitation=await queued(inviteEmail,'Your invitation');
    const callbackURL=invitation.text.split(' ').at(-1)!;
    assert.equal((await auth('sign-up/email',{email:waiting,callbackURL})).status,503);
    const publicBudget='auth:/api/auth/sign-up/email';
    async function exhaust(key:string,count:number) {
      const hash=createHash('sha256').update(key).digest('hex');
      await query(`INSERT INTO request_limits (key,count,expires_at) VALUES ($1,$2,now()+interval '1 minute')
        ON CONFLICT (key) DO UPDATE SET count=excluded.count,expires_at=excluded.expires_at`,[hash,count]);
    }
    await exhaust(`${publicBudget}:${inviteEmail}`,5);
    assert.equal((await auth('sign-up/email',{email:inviteEmail})).status,429);
    await exhaust(publicBudget,400);
    assert.equal((await auth('sign-up/email',{email:waiting,callbackURL})).status,429);
    const operatorEmail='enrollment-operator@example.invalid';
    fixturePublisher=waiting;
    assert.equal((await auth('sign-up/email',{email:operatorEmail,callbackURL:'/setup'})).status,429);
    const operator=await publisherSignup(operatorEmail);
    assert.equal(operator.status,200);
    assert.equal(cookies(operator),'');
    assert.equal((await query('SELECT id FROM auth_user WHERE email=$1',[operatorEmail])).rowCount,0);
    const operatorToken=await enrollmentToken(operatorEmail);
    assert.ok(operatorToken);
    const invitee=await auth('sign-up/email',{email:inviteEmail,callbackURL});
    assert.equal(invitee.status,200);
    assert.equal(cookies(invitee),'');
    const firstInviteToken=await enrollmentToken(inviteEmail);
    assert.ok(firstInviteToken);
    assert.equal((await auth('sign-up/email',{email:inviteEmail,callbackURL})).status,200);
    assert.equal(await enrollmentToken(inviteEmail),firstInviteToken);
    const obsoleteRecipients:string[]=[];
    for(let index=0;index<3;index++) {
      const obsolete=`superseded-signup-${index}@example.invalid`;
      obsoleteRecipients.push(obsolete);
      await mutate(owner,company,{action:'invite',email:obsolete,role:'employee'});
      const older=await queued(obsolete,'Your invitation');
      assert.equal((await auth('sign-up/email',{email:obsolete,callbackURL:older.text.split(' ').at(-1)})).status,200);
      await mutate(owner,company,{action:'invite',email:obsolete,role:'employee'});
    }
    await mutate(owner,company,{action:'invite',email:inviteEmail,role:'employee'});
    const replacementInvite=await queued(inviteEmail,'Your invitation');
    const replacementCallback=replacementInvite.text.split(' ').at(-1)!;
    assert.notEqual(replacementCallback,callbackURL);
    assert.equal((await auth('sign-up/email',{email:inviteEmail,callbackURL:replacementCallback})).status,200);
    const replacementEnrollment=await queued(inviteEmail,'Verify');
    const enrollmentUrl=new URL(replacementEnrollment.text.split(' ').at(-1)!);
    const target=new URL(replacementCallback);
    assert.equal(enrollmentUrl.searchParams.get('next'),target.pathname+target.search);
    const replacementToken=enrollmentUrl.searchParams.get('token');
    assert.ok(replacementToken&&replacementToken!==firstInviteToken);
    assert.equal((await query('SELECT id FROM auth_user WHERE email=$1',[inviteEmail])).rowCount,0);
    const aws=await startAwsFixture();
    await mockMail(aws,async()=>{
      for(let tick=0;tick<3;tick++) {
        await runManagedTick();
        // Advance the scheduler interval for enrollment workers that saw the same recipient lock.
        await query(`UPDATE delivery_jobs SET next_at=now() WHERE status='retry'
          AND last_error='Password update is in progress' AND event_key LIKE 'enrollment-invite:%'`);
      }
      const recipients=aws.emailRequests.flatMap(request=>request.recipients);
      assert.ok(recipients.includes(ownerEmail),'The managed tick sends the password reset despite older enrollments');
      const mail=aws.emailRequests.filter(request=>request.recipients.includes(inviteEmail)).map(request=>JSON.parse(request.body).subject);
      assert.ok(mail.includes('Your invitation · Claim'),'The managed tick sends the invitation despite older enrollments');
      assert.equal(mail.filter(subject=>subject==='Verify your email · Claim').length,1,'Only the replacement enrollment is sent');
      const obsolete=aws.emailRequests.filter(request=>request.recipients.some((recipient:string)=>obsoleteRecipients.includes(recipient)));
      assert.ok(obsolete.every(request=>JSON.parse(request.body).subject!=='Verify your email · Claim'));
      const operatorMail=aws.emailRequests.find(request=>request.recipients.includes(operatorEmail));
      assert.ok(operatorMail,'The managed tick sends company setup mail while public enrollment is full');
      assert.ok(operatorMail.body.includes('/sign-up?'));
    });
    const confirmed=await auth('complete-sign-up',{email:operatorEmail,token:operatorToken,name:'Company Operator',password});
    assert.equal(confirmed.status,200);
    assert.ok(cookies(confirmed));
    assert.ok(await createCompany(cookies(confirmed),'Verified operator fixture'));
    const inviteeConfirmed=await auth('complete-sign-up',{email:inviteEmail,token:replacementToken,name:'Invited operator fixture',password});
    assert.equal(inviteeConfirmed.status,200);
    const accepted=await accept(request('/api/invitations/accept',{token:target.searchParams.get('token')},cookies(inviteeConfirmed)));
    assert.equal(accepted.status,200);
  } finally {
    await clearOutbox();
    await query("DELETE FROM auth_verification WHERE value LIKE 'enrollment-fixture-%@example.invalid'");
  }
});

test('publisher signup keeps reserved queue capacity when public lookup is full and a refresh is skipped',async t=>{
  const email = 'reserved-publisher@example.test';
  const publisherUrl = 'https://publisher.example.test/cloud/auth/first-publisher';
  const env = {
    NEANDER_AUTH_FIRST_PUBLISHER_URL:publisherUrl,
    NEANDER_AUTH_CREDENTIAL_MODE:'',
    JOB_TICK_SECRET:'fictional-scheduler-secret-for-tests',
  };
  const saved = Object.entries(env).map(([key])=>[key,process.env[key]] as const);
  Object.assign(process.env,env);

  let verified = false;
  const fetchToken = t.mock.fn(async()=> 'fixture-token');
  const tokenClient = new IdTokenClient({targetAudience:publisherUrl,idTokenProvider:{fetchIdToken:fetchToken}});
  t.mock.method(GoogleAuth.prototype,'getIdTokenClient',async()=>tokenClient);
  const requestPublisher = t.mock.fn(async()=>verified ? Response.json({email}) : new Response(null,{status:409}));
  const fetch = globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    if (String(input) !== publisherUrl) return fetch(input,init);
    assert.equal(init?.method,'POST');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fixture-token');
    return requestPublisher();
  });

  const signupForSetup = (mailbox:string)=>auth('sign-up/email',{email:mailbox,callbackURL:'/setup'});
  const managedTick = ()=>tick(request('/api/jobs/tick',{},'','',{Authorization:'Bearer '+tickToken(true)}));
  const hash = (key:string)=>createHash('sha256').update(key).digest('hex');
  const signupBudget = 'auth:/api/auth/sign-up/email';
  const lookupKey = hash(signupBudget+':publisher-lookup');
  const refreshKey = hash('jobs:signup-publisher-refresh');
  const keys = [lookupKey,refreshKey,hash(signupBudget),hash(signupBudget+':setup'),hash(signupBudget+':setup:'+email)];
  const assertLookupCalls = (count:number)=>{
    assert.equal(fetchToken.mock.callCount(),count);
    assert.equal(requestPublisher.mock.callCount(),count);
  };

  try {
    await query('DELETE FROM request_limits WHERE key=ANY($1)',[keys]);
    await query("DELETE FROM auth_verification WHERE identifier='signup-publisher'");
    await query(`INSERT INTO request_limits (key,count,expires_at)
      VALUES ($1,11,now()+interval '1 minute'),($2,400,now()+interval '1 minute')`,[lookupKey,hash(signupBudget)]);
    assert.equal((await signupForSetup(email)).status,409);
    assertLookupCalls(1);
    assert.equal((await signupForSetup('unrelated@example.test')).status,429);
    assertLookupCalls(1);

    verified = true;
    assert.equal((await tick(request('/api/jobs/tick',{}))).status,401);
    assert.equal((await managedTick()).status,200);
    assertLookupCalls(2);

    // Advance the marker's age past two minutes while keeping the synthetic rate windows open.
    await query(`UPDATE auth_verification SET expires_at=expires_at-interval '130 seconds'
      WHERE identifier='signup-publisher'`);
    assert.equal((await managedTick()).status,200);
    assertLookupCalls(2);
    assert.equal((await signupForSetup(email)).status,200);
    const {enrollmentIdentifier} = await queued(email,'Verify');
    assert.ok(enrollmentIdentifier);
    assert.equal((await query('SELECT 1 FROM delivery_jobs WHERE event_key=$1',
      ['enrollment-setup:'+enrollmentIdentifier])).rowCount,1);
    assert.equal((await query('SELECT 1 FROM auth_user WHERE email=$1',[email])).rowCount,0);
    assertLookupCalls(2);

    await query(`UPDATE request_limits SET expires_at=now()-interval '1 second' WHERE key=$1`,[refreshKey]);
    assert.equal((await managedTick()).status,200);
    assertLookupCalls(3);
  } finally {
    for (const [key,value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await clearOutbox();
    await query("DELETE FROM auth_verification WHERE identifier='signup-publisher' OR value=$1",[email]);
    await query('DELETE FROM request_limits WHERE key=ANY($1)',[keys]);
  }
});
