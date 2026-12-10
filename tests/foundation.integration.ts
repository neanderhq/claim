import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { hashPassword } from 'better-auth/crypto';
import { getPasswordMutationPool, getPasswordRecoveryPool, getPool, query } from '../db/client';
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
import { transaction } from '../server/transaction';
import { tenantAuth } from '../server/managed-auth';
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
async function createCompany(cookie:string,name:string) {const response=await setup(request('/api/setup',{name,currency:'EUR',setupKey:process.env.COMPANY_SETUP_KEY,receiptThresholdMinor:'1000'},cookie));assert.equal(response.status,201,JSON.stringify(await response.clone().json()));return (await response.json()).companyId as string;}
async function snapshot(cookie:string,company:string) {const response=await settings(request('/api/settings',undefined,cookie,company));assert.equal(response.status,200);return response.json();}
async function mutate(cookie:string,company:string,body:unknown,status=200) {const response=await update(request('/api/settings',body,cookie,company));assert.equal(response.status,status,JSON.stringify(await response.clone().json()));return response;}
async function queued(to:string,subject:string) {const rows=await query("SELECT payload AS encrypted_message FROM delivery_jobs WHERE payload<>'' ORDER BY created_at DESC");for(const row of rows.rows) {const message=unseal(String(row.encrypted_message));if(message.to===to&&message.subject.includes(subject))return message;}throw new Error('Durable email not queued');}
async function enrollmentToken(email:string) {
  const mail=await queued(email,'Verify');
  const url=new URL(mail.text.split(' ').at(-1)!);
  assert.equal(url.pathname,'/sign-up');
  return url.searchParams.get('token');
}
after(async()=>{await getPool().end();});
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
  await runManagedTick();
  const remaining = await counts();
  for (const key of activeKeys) assert.equal(remaining.get(key), 1);
  assert.equal(remaining.size, activeKeys.length + 1);
  assert.equal((await query('SELECT key FROM request_limits WHERE expires_at < now()')).rowCount, 1);

  await runManagedTick();
  assert.deepEqual(await counts(), new Map(activeKeys.map(key => [key, 1])));
});
test('empty-install migrations, real authentication, company administration and isolation',async()=>{
  assert.equal((await query('SELECT count(*)::int AS n FROM claim_migrations')).rows[0].n,2);
  assert.equal((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n,0);
  const adminEmail='admin@example.test', outsiderEmail='outsider@example.test';
  const adminCookie=await signup(adminEmail),otherCookie=await signup(outsiderEmail);
  assert.equal((await me(request('/api/me'))).status,401);
  assert.equal((await setup(request('/api/setup',{name:'Wrong',currency:'EUR',setupKey:'wrong'},adminCookie))).status,403);
  assert.equal((await setup(request('/api/setup',{},adminCookie,'',{Origin:'https://attacker.test'}))).status,403);
  const companyA=await createCompany(adminCookie,'Company A'),companyB=await createCompany(otherCookie,'Company B');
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
test('pending public enrollment leaves workspace reads, sign-in, and approved enrollment available',async t=>{
  const email='pending-enrollment@example.test';
  const independent='independent-enrollment@example.test';
  const adminCookie=await signin('admin@example.test');
  const prepare=async(address:string,options:Record<string,string|undefined>={})=>{
    assert.equal((await auth('sign-up/email',{email:address,...options})).status,200);
    return {email:address,token:await enrollmentToken(address),name:'Enrollment fixture',password};
  };
  const held=await prepare(email),other=await prepare(independent);
  const operator=await prepare('reserved-setup-enrollment@example.test',{setupKey:process.env.COMPANY_SETUP_KEY});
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
  assert.equal((await auth('sign-up/email',{email:operatorEmail,setupKey:process.env.COMPANY_SETUP_KEY})).status,200);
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
test('a login wait leaves shared reads and password recovery available',async()=>{
  await query('DELETE FROM request_limits');
  const logins=['held-login-one@example.test','held-login-two@example.test'];
  for(const email of logins)await signup(email);
  const recoveryEmail='recovery-during-login-wait@example.test';
  const cookie=await signup(recoveryEmail);
  assert.equal((await auth('request-password-reset',{email:recoveryEmail})).status,200);
  const reset=new URL((await queued(recoveryEmail,'Reset')).text.split(' ').at(-1)!).searchParams.get('token');
  const pending:Promise<Response>[]=[];
  try {
    await transaction(async client=>{
      for(const email of logins)await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email]);
      pending.push(...logins.map(email=>auth('sign-in/email',{email,password})));
      let waiting=0;
      for(let attempt=0;attempt<100&&waiting<2;attempt++){
        const {rows:[row]}=await client.query<{waiting:number}>(`SELECT count(*)::int AS waiting FROM pg_locks
          WHERE locktype='advisory' AND NOT granted AND classid=hashtext('claim-identity')::oid
            AND objid IN (hashtext($1)::oid,hashtext($2)::oid)`,logins);
        waiting=row.waiting;
        if(waiting<2)await delay(10);
      }
      assert.equal(waiting,2);
      const deadline=delay(1400,undefined,{ref:false}).then(()=>assert.fail('Independent work waited for the login transactions'));
      const signup=await Promise.race([auth('sign-up/email',{email:logins[0]}),deadline]);
      assert.equal(signup.status,409);
      assert.equal((await Promise.race([me(request('/api/me',undefined,cookie)),deadline])).status,200);
      assert.equal((await Promise.race([auth('reset-password',{token:reset,newPassword:randomUUID()}),deadline])).status,200);
    });
  } finally {
    await Promise.allSettled(pending);
  }
  assert.deepEqual((await Promise.all(pending)).map(response=>response.status),[200,200]);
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
  const pool=getPasswordRecoveryPool();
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
  const pool=getPasswordMutationPool();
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
    import {getPool,getPasswordMutationPool,getPasswordRecoveryPool,getPasswordSignInPool} from './db/client.ts';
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
    await Promise.all([getPool().end(),getPasswordMutationPool().end(),getPasswordRecoveryPool().end(),getPasswordSignInPool().end()]);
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
    assert.equal(await authInSeparateProcess('sign-in/email',{email,password}),409);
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
  assert.equal((await auth('sign-in/email',{email,password})).status,401);
  assert.equal((await auth('reset-password',reset)).status,200);
  assert.equal((await auth('reset-password',reset)).status,400);
  await signin(email,reset.newPassword);
});

test('reset expired/used tokens, password changes and session revocation',async()=>{
  // Clear rate state only in this isolated test DB between independent scenarios.
  await query('DELETE FROM auth_rate_limit'); await query("DELETE FROM request_limits WHERE key<>''");
  const email='security@example.test',cookie1=await signup(email),cookie2=await signin(email),securityCompany=await createCompany(cookie1,'Security sole admin');
  const listing=await auth('list-sessions',undefined,cookie1);assert.equal(listing.status,200);const sessions=await listing.json();assert.equal(sessions.length,2);
  const same=await auth('change-password',{currentPassword:password,newPassword:password,revokeOtherSessions:false},cookie1);assert.equal(same.status,400);const changed=await auth('change-password',{currentPassword:password,newPassword:'New-password-123456',revokeOtherSessions:false},cookie1);
  assert.equal(changed.status,200,JSON.stringify(await changed.clone().json()));const updatedCookie=cookies(changed)||cookie1;
  assert.equal((await me(request('/api/me',undefined,cookie2))).status,401);
  assert.equal((await me(request('/api/me',undefined,updatedCookie))).status,200);
  assert.equal((await auth('sign-in/email',{email,password})).status,401);
  const fresh=await signin(email,'New-password-123456');
  const list=await (await auth('list-sessions',undefined,updatedCookie)).json();
  const current=await (await auth('get-session',undefined,updatedCookie)).json();
  const other=list.find((s:{token:string})=>s.token!==current.session.token);assert.ok(other);
  assert.equal((await auth('revoke-session',{token:other.token},updatedCookie)).status,200);
  assert.equal((await me(request('/api/me',undefined,fresh))).status,401);
  const reset=await auth('request-password-reset',{email,redirectTo:origin+'/reset-password'});assert.equal(reset.status,200);
  const resetMessage=await queued(email,'Reset');let token=new URL(resetMessage.text.split(' ').at(-1)!).searchParams.get('token');assert.ok(token);
  await query("UPDATE auth_verification SET expires_at=now()-interval '1 minute' WHERE value=(SELECT id FROM auth_user WHERE email=$1)",[email]);
  assert.equal((await auth('reset-password',{token,newPassword:'Reset-password-12345'})).status,400);
  const requested=await auth('request-password-reset',{email});assert.equal(requested.status,200);
  token=new URL((await queued(email,'Reset')).text.split(' ').at(-1)!).searchParams.get('token');
  const result=await auth('reset-password',{token,newPassword:'Reset-password-12345'});assert.equal(result.status,200,JSON.stringify(await result.clone().json()));
  assert.equal((await auth('reset-password',{token,newPassword:'Replay-password-12345'})).status,400);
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
      const verificationEmail='backlogged-verification@example.test';
      await signup(verificationEmail);
      const {rows:[verificationAccount]}=await query<{id:string}>(
        'UPDATE auth_user SET email_verified=false WHERE email=$1 RETURNING id',[verificationEmail],
      );
      const verificationKeys=Array.from({length:9},()=>`verification:${randomUUID()}`);
      for(const key of verificationKeys)await queueEmail({
        ...message,to:verificationEmail,accountId:verificationAccount.id,
        verification:true,expiresAt:Date.now()+60_000,
      },key);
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
      const response=await auth('sign-up/email',{email:recipient,setupKey:process.env.COMPANY_SETUP_KEY});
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
      SELECT j.id FROM auth_verification v JOIN delivery_jobs j ON j.event_key='enrollment:'||v.identifier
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

test('deferred enrollment keeps password reset and invitation delivery available',async()=>{
  await query('DELETE FROM auth_rate_limit');
  await query('DELETE FROM request_limits');
  await clearOutbox();
  try {
    const ownerEmail='backlog-owner@example.invalid', inviteEmail='backlog-invite@example.invalid';
    const owner=await signup(ownerEmail);
    const company=await createCompany(owner,'Delivery backlog fixture');
    for(let index=0;index<16;index++){
      const identifier=randomUUID(), email=`enrollment-fixture-${index}@example.invalid`;
      const expiresAt=Date.now()+60*60*1000;
      await query('INSERT INTO auth_verification (id,identifier,value,expires_at) VALUES ($1,$2,$3,$4)',
        [randomUUID(),identifier,email,new Date(expiresAt)]);
      await queueEmail({to:email,subject:'Verify your email · Claim',text:'Fictional enrollment link',
        enrollmentIdentifier:identifier,expiresAt,verification:true},'enrollment:'+identifier);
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
    assert.equal((await auth('sign-up/email',{email:operatorEmail,setupKey:'incorrect-setup-key'})).status,429);
    const operator=await auth('sign-up/email',{email:operatorEmail,setupKey:process.env.COMPANY_SETUP_KEY});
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
      for(let tick=0;tick<3;tick++) await runManagedTick();
      const recipients=aws.emailRequests.flatMap(request=>request.recipients);
      assert.ok(recipients.includes(ownerEmail),'The managed tick sends the password reset despite older enrollments');
      const mail=aws.emailRequests.filter(request=>request.recipients.includes(inviteEmail)).map(request=>JSON.parse(request.body).subject);
      assert.ok(mail.includes('Your invitation · Claim'),'The managed tick sends the invitation despite older enrollments');
      assert.equal(mail.filter(subject=>subject==='Verify your email · Claim').length,1,'Only the replacement enrollment is sent');
      const obsolete=aws.emailRequests.filter(request=>request.recipients.some((recipient:string)=>obsoleteRecipients.includes(recipient)));
      assert.ok(obsolete.every(request=>JSON.parse(request.body).subject!=='Verify your email · Claim'));
      const operatorMail=aws.emailRequests.find(request=>request.recipients.includes(operatorEmail));
      assert.ok(operatorMail,'The managed tick sends company setup mail while public enrollment is full');
      assert.ok(!operatorMail.body.includes(process.env.COMPANY_SETUP_KEY!));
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
