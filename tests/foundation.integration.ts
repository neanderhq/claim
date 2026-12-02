import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import type { SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { getPool, query } from '../db/client';
import { GET as authGET, POST as authPOST } from '../app/api/auth/[...all]/route';
import { GET as me } from '../app/api/me/route';
import { POST as setup } from '../app/api/setup/route';
import { GET as settings, POST as update } from '../app/api/settings/route';
import { POST as accept } from '../app/api/invitations/accept/route';
import { GET as claims, POST as createClaim } from '../app/api/claims/route';
import { POST as exportClaims } from '../app/api/export/route';
import { seal, unseal, queueEmail } from '../server/email';
import { providerSend, runJobs, authenticateTick, retryDelivery } from '../server/automation';
import { transaction } from '../server/transaction';
import { startAwsFixture } from '../scripts/test-native-aws.mjs';
const origin='http://127.0.0.1:3000', password='Initial-password-12345';
function request(path:string, body?:unknown, cookie='',company='',extra:Record<string,string>={}) { return new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{cookie}:{}),...(company?{'x-claim-company':company}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})}); }
function cookies(response:Response) {return response.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');}
async function auth(path:string,body?:unknown,cookie='') {return (body===undefined?authGET:authPOST)(request('/api/auth/'+path,body,cookie));}
async function signup(email:string) {const response=await auth('sign-up/email',{email,name:email.split('@')[0],password});assert.equal(response.status,200,JSON.stringify(await response.clone().json()));return cookies(response);}
async function signin(email:string,pass=password) {const response=await auth('sign-in/email',{email,password:pass});assert.equal(response.status,200,JSON.stringify(await response.clone().json()));return cookies(response);}
async function createCompany(cookie:string,name:string) {const response=await setup(request('/api/setup',{name,currency:'EUR',setupKey:process.env.COMPANY_SETUP_KEY,receiptThresholdMinor:'1000'},cookie));assert.equal(response.status,201,JSON.stringify(await response.clone().json()));return (await response.json()).companyId as string;}
async function snapshot(cookie:string,company:string) {const response=await settings(request('/api/settings',undefined,cookie,company));assert.equal(response.status,200);return response.json();}
async function mutate(cookie:string,company:string,body:unknown,status=200) {const response=await update(request('/api/settings',body,cookie,company));assert.equal(response.status,status,JSON.stringify(await response.clone().json()));return response;}
async function queued(to:string,subject:string) {const rows=await query("SELECT payload AS encrypted_message FROM delivery_jobs WHERE payload<>'' ORDER BY created_at DESC");for(const row of rows.rows) {const message=unseal(String(row.encrypted_message));if(message.to===to&&message.subject.includes(subject))return message;}throw new Error('Durable email not queued');}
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
  assert.equal((await accept(request('/api/invitations/accept',{token},otherCookie))).status,400); // verified wrong email
  assert.equal((await accept(request('/api/invitations/accept',{token},employeeCookie))).status,200);
  assert.equal((await me(request('/api/me',undefined,employeeCookie))).status,200);
  assert.equal((await (await auth('get-session',undefined,employeeCookie)).json()).user.emailVerified,true);
  const verificationMail=await queued(employeeEmail,'Verify');
  const verificationURL=new URL(verificationMail.text.split(' ').at(-1)!);
  const verified=await authGET(new Request(verificationURL,{headers:{cookie:employeeCookie}}));assert.ok([200,302].includes(verified.status));
  const outsiderVerification=new URL((await queued(outsiderEmail,'Verify')).text.split(' ').at(-1)!);
  assert.ok([200,302].includes((await authGET(new Request(outsiderVerification))).status));
  assert.equal((await accept(request('/api/invitations/accept',{token},employeeCookie))).status,400);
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
  // A second administrator allows changes, but simultaneous demotions retain one.
  const employeeId=(await snapshot(adminCookie,companyA)).people.find((p:{email:string})=>p.email===employeeEmail).id;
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
  const outcomes=await Promise.all([update(request('/api/settings',{action:'member',id:first.people[0].id,role:'employee',active:true,version:1},adminCookie,companyA)),update(request('/api/settings',{action:'member',id:employeeId,role:'employee',active:true,version:5},employeeCookie,companyA))]);
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
  assert.equal((await query("SELECT count(*)::int n FROM memberships WHERE company_id=$1 AND role='admin' AND active",[companyA])).rows[0].n,1);
  assert.ok(Number((await query('SELECT count(*)::int n FROM foundation_audit')).rows[0].n)>=10);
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

test('durable SES queue, dedupe, transaction rollback, claims and uncertain sends without external mail',async()=>{
  await query('DELETE FROM delivery_attempts'); await query('DELETE FROM delivery_jobs');
  const message={to:'queued@example.test',subject:'Reset your password · Claim',text:'one-time-secret-test-link'};
  await assert.rejects(transaction(async client=>{await queueEmail(message,'rolled-back',client);throw new Error('rollback');}));
  assert.equal((await query('SELECT count(*)::int n FROM delivery_jobs')).rows[0].n,0);
  await Promise.all([queueEmail(message,'dedupe'),queueEmail(message,'dedupe')]);
  const pending=(await query('SELECT * FROM delivery_jobs')).rows[0];
  assert.ok(!String(pending.payload).includes(message.text));
  assert.equal((await query('SELECT count(*)::int n FROM delivery_jobs')).rows[0].n,1);
  let calls=0; const never=async()=>{calls++;throw new Error('No external mail permitted');};
  assert.equal((await providerSend(message,'qa',never)).status,'qa_blocked');
  assert.equal((await providerSend({...message,to:'real@example.com'},'missing',never)).status,'not_configured');
  Object.assign(process.env,{NEANDER_EMAIL_FROM:'sender@example.invalid',AWS_SES_CONFIGURATION_SET:'claim-fixture',AWS_REGION:'us-east-1'});
  assert.equal((await providerSend({...message,to:'real@example.com'},'disabled',never)).status,'disabled');
  assert.equal(calls,0);
  const oldMode=process.env.NODE_ENV;Object.assign(process.env,{NODE_ENV:'production'});
  const capture=async (message:SendEmailCommandInput)=>{
    assert.equal(message.FromEmailAddress,'sender@example.invalid');
    assert.equal(message.ConfigurationSetName,'claim-fixture');
    assert.deepEqual(message.Destination?.ToAddresses,['real@example.com']);
    assert.equal(message.EmailTags?.[0].Value, createHash('sha256').update('capture').digest('hex'));
    assert.ok(message.Content?.Simple?.Body?.Text?.Data?.length);
    return {MessageId:'captured-provider-id'};
  };
  assert.equal((await providerSend({...message,to:'real@example.com'},'capture',capture)).providerId,'captured-provider-id');
  assert.equal((await providerSend({...message,to:'real@example.com'},'unknown',never)).status,'uncertain');
  const unavailable=async()=>{throw Object.assign(new Error('Provider unavailable'),{$metadata:{httpStatusCode:503}});};
  assert.equal((await providerSend({...message,to:'real@example.com'},'unavailable',unavailable)).status,'uncertain');
  Object.assign(process.env,{NODE_ENV:oldMode??'test',NEANDER_EMAIL_FROM:'',AWS_SES_CONFIGURATION_SET:''});
  await Promise.all([runJobs(),runJobs()]);
  assert.equal((await query('SELECT status FROM delivery_jobs')).rows[0].status,'qa_blocked');
  assert.equal((await query('SELECT count(*)::int n FROM delivery_attempts')).rows[0].n,1);
  await query("UPDATE delivery_jobs SET status='processing',next_at=now()-interval '1 minute'");
  await runJobs();
  assert.equal((await query('SELECT status FROM delivery_jobs')).rows[0].status,'uncertain');
  await runJobs();assert.equal((await query('SELECT status FROM delivery_jobs')).rows[0].status,'uncertain');
  await queueEmail({...message,to:'restart@example.com',subject:'Restart worker fixture'},'worker-restart');const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',"const a=await import('./server/automation.ts');await a.runJobs();const d=await import('./db/client.ts');await d.getPool().end()"],{cwd:process.cwd(),env:process.env,encoding:'utf8',timeout:30000});assert.equal(child.status,0,child.stderr);assert.equal((await query("SELECT status FROM delivery_jobs WHERE event_key='worker-restart'")).rows[0].status,'not_configured');
  const user=(await query("SELECT id,email FROM auth_user WHERE email='security@example.test'")).rows[0];
  await queueEmail({...message,to:String(user.email),accountId:String(user.id),expiresAt:Date.now()-1000},'expired-account-link');
  await queueEmail({...message,to:String(user.email),accountId:String(user.id),expiresAt:Date.now()+60000,resetIdentifier:'already-consumed'},'used-account-link');
  await runJobs();
  const cancelled=(await query("SELECT status FROM delivery_jobs WHERE event_key IN ('expired-account-link','used-account-link')")).rows;
  assert.equal(cancelled.length,2);assert.ok(cancelled.every(row=>row.status==='cancelled'));
  assert.throws(()=>authenticateTick(new Request(origin+'/api/jobs/tick')));
});


test('delivery claims commit before transport, explicit 429 throttles respect the retry cap, and ticks require authentication',async()=>{
  await query('DELETE FROM delivery_attempts');await query('DELETE FROM delivery_jobs');
  const companyId=(await query('SELECT id FROM companies LIMIT 1')).rows[0].id as string;
  await queueEmail({to:'capture@example.com',subject:'Captured retry · Claim',text:'Private test message'},'retry-cap',undefined,companyId);
  const oldMode=process.env.NODE_ENV;
  Object.assign(process.env,{NODE_ENV:'production',NEANDER_EMAIL_FROM:'sender@example.invalid',AWS_SES_CONFIGURATION_SET:'claim-fixture',AWS_REGION:'us-east-1'});
  let calls=0;
  const reject=async()=>{
    // A separate connection sees processing: the claim is already committed.
    assert.equal((await query("SELECT status FROM delivery_jobs WHERE event_key='retry-cap'")).rows[0].status,'processing');
    calls++;throw Object.assign(new Error('Definitively throttled'),{name:'TooManyRequestsException',$metadata:{httpStatusCode:429}});
  };
  try {
    for(let i=1;i<=5;i++) {
      await runJobs(reject);
      const row=(await query("SELECT * FROM delivery_jobs WHERE event_key='retry-cap'")).rows[0];
      assert.equal(row.attempts,i);assert.equal(row.status,i===5?'failed':'retry');
      assert.ok(new Date(String(row.next_at)).getTime()>Date.now());
      await query('UPDATE delivery_jobs SET next_at=now() WHERE id=$1',[row.id]);
    }
    await runJobs(reject);assert.equal(calls,5);
    const row=(await query('SELECT * FROM delivery_jobs')).rows[0];
    assert.equal(await transaction(c=>retryDelivery(c,row.id as string,companyId)),0);
    await query("UPDATE delivery_jobs SET attempts=1,status='uncertain' WHERE id=$1",[row.id]);
    assert.equal(await transaction(c=>retryDelivery(c,row.id as string,companyId)),0);
    await query("UPDATE delivery_jobs SET status='not_configured' WHERE id=$1",[row.id]);
    assert.equal(await transaction(c=>retryDelivery(c,row.id as string,companyId)),1);
    assert.equal(await transaction(c=>retryDelivery(c,row.id as string,'00000000-0000-0000-0000-000000000000')),0);
    process.env.JOB_TICK_SECRET='short';assert.throws(()=>authenticateTick(new Request(origin+'/api/jobs/tick')));
    process.env.JOB_TICK_SECRET='isolated-tick-secret-at-least-32-characters';
    assert.throws(()=>authenticateTick(new Request(origin+'/api/jobs/tick',{headers:{authorization:'Bearer wrong'}})));
    assert.doesNotThrow(()=>authenticateTick(new Request(origin+'/api/jobs/tick',{headers:{authorization:`Bearer ${process.env.JOB_TICK_SECRET}`}})));
    assert.equal((await providerSend({to:'never@example.test',subject:'QA · Claim',text:'blocked'},'qa',reject)).status,'qa_blocked');
    assert.equal(calls,5);
  } finally {Object.assign(process.env,{NODE_ENV:oldMode??'test',NEANDER_EMAIL_FROM:'',AWS_SES_CONFIGURATION_SET:'',JOB_TICK_SECRET:''});}
});

test('signed SES 503 stays uncertain while a separate 429 recovers through the durable queue',async()=>{
  await query('DELETE FROM delivery_attempts');
  await query('DELETE FROM delivery_jobs');
  const companyId=(await query('SELECT id FROM companies LIMIT 1')).rows[0].id as string;
  const aws=await startAwsFixture({emailResponses:[503,429,200]});
  const environment={...aws.environment,NODE_ENV:'production'};
  const previous=Object.entries(environment).map(([key])=>[key,process.env[key]] as const);
  Object.assign(process.env,environment);
  const state=async (event:string)=>(await query<{id:string;status:string;attempts:number;provider_id:string|null}>(
    'SELECT id,status,attempts,provider_id FROM delivery_jobs WHERE event_key=$1',[event],
  )).rows[0];
  const releaseBackoff=(id:string)=>query('UPDATE delivery_jobs SET next_at=now() WHERE id=$1',[id]);
  try {
    await queueEmail({to:'uncertain@claim.example.invalid',subject:'503 fixture',text:'Fictional receipt notice'},'ses-503',undefined,companyId);
    assert.equal((await runJobs()).processed,1);
    const uncertain=await state('ses-503');
    assert.deepEqual([uncertain.status,uncertain.attempts,uncertain.provider_id],['uncertain',1,null]);
    await releaseBackoff(uncertain.id);
    assert.equal((await runJobs()).processed,0);
    assert.equal(await transaction(c=>retryDelivery(c,uncertain.id,companyId)),0);
    assert.deepEqual(await state('ses-503'),uncertain);
    assert.deepEqual(aws.emailRequests.map(request=>request.status),[503]);
    assert.equal(aws.inbox.length,0);

    await queueEmail({to:'throttled@claim.example.invalid',subject:'429 fixture',text:'Fictional receipt notice'},'ses-429',undefined,companyId);
    assert.equal((await runJobs()).processed,1);
    const throttle=await state('ses-429');
    assert.deepEqual([throttle.status,throttle.attempts,throttle.provider_id],['retry',1,null]);
    assert.equal((await runJobs()).processed,0);
    await releaseBackoff(throttle.id);
    assert.equal((await runJobs()).processed,1);
    assert.deepEqual(aws.emailRequests.map(request=>request.status),[503,429,200]);
    assert.deepEqual(aws.emailRequests[1].tags,aws.emailRequests[2].tags);
    assert.equal(aws.inbox.length,1);
    const recovered=await state('ses-429');
    assert.deepEqual([recovered.status,recovered.attempts,recovered.provider_id],['provider_accepted',2,aws.inbox[0].id]);
    for(const [id,expected] of [[uncertain.id,['uncertain']],[recovered.id,['retry','provider_accepted']]] as const) {
      const result=await query('SELECT status FROM delivery_attempts WHERE job_id=$1 ORDER BY created_at',[id]);
      assert.deepEqual(result.rows.map(row=>row.status),expected);
    }
  } finally {
    for(const [key,value] of previous) {
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    await aws.close();
  }
});

test('historical Resend retry replays its original body and new invitations keep their copy',async()=>{
  await query('DELETE FROM auth_rate_limit');
  await query('DELETE FROM request_limits');
  await query('DELETE FROM delivery_attempts');
  await query('DELETE FROM delivery_jobs');
  const admin = await signup('dispatch-admin@example.test');
  const companyId = await createCompany(admin,'Dispatch fixture');
  const recipient = 'invited-worker@example.invalid';
  await mutate(admin,companyId,{action:'invite',email:recipient,role:'employee'});
  const {templateOrigin} = await queued(recipient,'Your invitation');
  assert.equal(templateOrigin,origin);

  const legacyKey = 'old-hash';
  const legacyMessage = {
    to:'recipient@example.invalid',
    subject:'Claim report update',
    text:'The report is available. Review the report: https://claim.example.invalid/claims?id=fictional-report'
  };
  // This encrypted retry predates the template marker. The provider has a receipt from its first attempt.
  await query("INSERT INTO delivery_jobs (id,event_key,payload,status,attempts) VALUES ($1,$2,$3,'retry',1)",[
    '4a588ec1-f0ee-43b0-bd9f-c505e27d4180',legacyKey,seal(legacyMessage)
  ]);
  const historicalKey = createHash('sha256').update(legacyKey).digest('hex');
  // Request bytes captured from the baseline sender, with no company association.
  const historicalBody = 'ded12c384dad5d3994af3c9eeb178062ee3381547eab503dc8236808969810b9';
  const previousMode = process.env.NODE_ENV;
  Object.assign(process.env,{NODE_ENV:'production',RESEND_API_KEY:'fixture-only',EMAIL_FROM:'sender@example.invalid',EMAIL_DISPATCH_ENABLED:'1'});

  const invitations: Array<{key:string|null; body:string}> = [];
  const capture:typeof fetch = async (url,options) => {
    assert.equal(url,'https://api.resend.com/emails');
    const key = new Headers(options?.headers).get('Idempotency-Key');
    const body = String(options?.body);
    if (key === historicalKey) {
      const digest = createHash('sha256').update(body).digest('hex');
      return digest === historicalBody ? Response.json({id:'previously-accepted-receipt'}) : new Response('',{status:409});
    }
    invitations.push({key,body});
    return invitations.length===1 ? new Response('',{status:503}) : Response.json({id:'new-invitation-receipt'});
  };
  try {
    await Promise.all([runJobs(capture),runJobs(capture)]);
    const legacy = (await query('SELECT status,provider_id,attempts FROM delivery_jobs WHERE event_key=$1',[legacyKey])).rows[0];
    assert.deepEqual(legacy,{status:'provider_accepted',provider_id:'previously-accepted-receipt',attempts:2});
    assert.equal(invitations.length,1);
    const wire = JSON.parse(invitations[0].body);
    const invite = await queued(recipient,'Your invitation');
    const action = invite.text.slice(invite.text.lastIndexOf(' ')+1);
    assert.deepEqual(wire.to,[recipient]);
    assert.match(wire.html,/Sign in or create an account with this email, verify it, then accept within 7 days/);
    assert.match(wire.text,/Sign in or create an account with this email, verify it, then accept within 7 days/);
    assert.ok(wire.html.includes(`href="${action}"`));
    assert.ok(wire.text.includes(action));
    await query("UPDATE delivery_jobs SET next_at=now() WHERE status='retry'");
    await runJobs(capture);
    assert.equal(invitations.length,2);
    assert.deepEqual(invitations[0],invitations[1]);
  } finally {
    Object.assign(process.env,{NODE_ENV:previousMode??'test',RESEND_API_KEY:'',EMAIL_FROM:'',EMAIL_DISPATCH_ENABLED:'0'});
  }
});

test('43-character base64url outbox key supports sign-up and encrypted verification mail',async()=>{
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const saved=process.env.EMAIL_OUTBOX_KEY;process.env.EMAIL_OUTBOX_KEY='A'.repeat(43);
  try {
    const cookie=await signup('opaque-key@example.test');assert.ok(cookie);
    const verification=await queued('opaque-key@example.test','Verify');
    assert.equal(verification.verification,true);
  } finally {process.env.EMAIL_OUTBOX_KEY=saved;}
});

test('authentication and invitation mutations survive email enqueue failures',async()=>{
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const admin=(await query("SELECT u.email,m.company_id FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.role='admin' AND m.active AND u.email='outsider@example.test'")).rows[0];
  const cookie=await signin(String(admin.email));
  const saved=process.env.EMAIL_OUTBOX_KEY;process.env.EMAIL_OUTBOX_KEY='invalid';
  try {
    const result=await auth('sign-up/email',{email:'queue-failure@example.test',name:'Queue failure',password});
    assert.equal(result.status,200,JSON.stringify(await result.clone().json()));
    assert.equal((await query("SELECT count(*)::int n FROM auth_user WHERE email='queue-failure@example.test'")).rows[0].n,1);
    assert.ok(Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n)>=1);
    const invitation=await update(request('/api/settings',{action:'invite',email:'rollback-invite@example.test',role:'employee'},cookie,String(admin.company_id)));
    assert.equal(invitation.status,200);
    assert.equal((await query("SELECT count(*)::int n FROM invitations WHERE email='rollback-invite@example.test'")).rows[0].n,1);
    assert.ok((await snapshot(cookie,String(admin.company_id))).deliveries.some((job:{status:string})=>job.status==='failed'));
    const before=Number((await query("SELECT count(*)::int n FROM auth_verification WHERE value=(SELECT id FROM auth_user WHERE email='queue-failure@example.test')")).rows[0].n);
    const failedBeforeReset=Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n);
    assert.equal((await auth('request-password-reset',{email:'queue-failure@example.test'})).status,200);
    assert.ok(Number((await query("SELECT count(*)::int n FROM auth_verification WHERE value=(SELECT id FROM auth_user WHERE email='queue-failure@example.test')")).rows[0].n)>before);
    assert.ok(Number((await query("SELECT count(*)::int n FROM delivery_jobs WHERE status='failed'")).rows[0].n)>failedBeforeReset);
  } finally {process.env.EMAIL_OUTBOX_KEY=saved;}
});
