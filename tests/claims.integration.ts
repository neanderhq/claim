import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { before, after, beforeEach, test } from 'node:test';
import { randomUUID, createHash, createHmac } from 'node:crypto';
import childProcess, { execFile, type ChildProcess } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { query, getPool, getCommentNoticeReservationPool } from '../db/client';
import { Pool } from 'pg';
import { completeSyntheticSignup } from '../scripts/synthetic-signup';
import { GET, POST } from '../app/api/claims/route';
import { POST as upload } from '../app/api/claims/[reportId]/receipts/route';
import { GET as download } from '../app/api/receipts/[id]/route';
import { POST as retry } from '../app/api/receipts/[id]/ocr/route';
import { GET as exportGET, POST as exportPOST } from '../app/api/export/route';
import { POST as importPOST } from '../app/api/import/route';
import { GET as backupGET, POST as restorePOST } from '../app/api/recovery/route';
import { GET as logoGET, POST as logoPOST } from '../app/api/logo/route';
import { GET as companyGET } from '../app/api/company/route';
import { publicCompany } from '../server/logo';
import { GET as settingsGET, POST as settingsPOST } from '../app/api/settings/route';
import { runJobs, runTick } from '../server/automation';
import { runOcrJobs } from '../server/ocr';
import { extractReceipt, type Candidate } from '../server/ocr-extract';
import { amountMinor, convertExpense, decimalAmount, exponent, rateScaled, roundHalfEven, normalizeMerchant, calendarDate, MAX_MINOR } from '../lib/expense-money';
import { parseCsv } from '../lib/csv';
import { seal, sealRequest, unseal } from '../server/email';
import { transaction } from '../server/transaction';
import { importPreviewQuota } from '../server/claim-import';
import { seedSyntheticCompany } from '../scripts/seed-synthetic';
import { startAwsFixture } from '../scripts/test-native-aws.mjs';
const origin='http://127.0.0.1:3000';
process.env.BACKUP_SIGNING_KEY??='test-only-backup-signing-key-32-bytes-minimum';
const stableJson=(value:unknown):string=>value instanceof Date?JSON.stringify(value.toISOString()):Array.isArray(value)?`[${value.map(stableJson).join(',')}]`:value&&typeof value==='object'?`{${Object.entries(value as Record<string,unknown>).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`:JSON.stringify(value)??'null';
type Person={id:string;userId:string;cookie:string;company:string};
const people:Record<string,Person>={};
let company:string,second:string,category:string,center:string,team:string,reportId:string,lineId:string;
function request(path:string,who='owner',body?:unknown,extra:Record<string,string>={}){
 const p=people[who];return new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',cookie:p?.cookie||'','x-claim-company':p?.company||company,...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
async function result(response:Response,status=200){const body=await response.json();assert.equal(response.status,status,JSON.stringify(body));return body;}
function signBackup(value:Record<string,unknown>){delete value.signature;value.signature=createHmac('sha256',process.env.BACKUP_SIGNING_KEY!).update(JSON.stringify(value)).digest('hex');return value;}
async function view(id=reportId,who='owner'){return result(await GET(request('/api/claims?id='+id,who)));}
async function mutate(body:Record<string,unknown>,who='owner',status=200){return result(await POST(request('/api/claims',who,body)),status);}
async function create(who='owner'){return (await mutate({action:'create',title:'Client visit · synthetic'},who,201)).id as string;}
/** A draft is private until its owner asks a reviewer for a reason. This opens one as that does. */
async function ask(id=reportId){
 await query(`INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail)
  SELECT gen_random_uuid(),r.company_id,r.id,r.revision,r.revision,'reason_requested',m.user_id,m.id::text FROM expense_reports r JOIN memberships m ON m.id=r.owner_id WHERE r.id=$1`,[id]);
}
async function add(id=reportId,overrides:Record<string,unknown>={},who='owner'){
 const v=await view(id,who);await mutate({action:'line',reportId:id,version:v.report.version,merchant:'North Star, Coffee!',expenseDate:'2026-11-23',categoryId:category,purpose:'Client meeting',billable:true,costCenterId:center,notes:'No real expense',amount:'18.40',currency:'EUR',...overrides},who);return view(id,who);
}

test('a saturated database pool expires cancelled backup checkouts',async context=>{
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 assert.ok((pool.options.connectionTimeoutMillis??0)>0);
 const saturated=new Pool({...pool.options,max:1,connectionTimeoutMillis:250});
 const occupied=await saturated.connect();
 let pending=0;
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
   if(args.length||pending===2)return Reflect.apply(realConnect,undefined,args);
   pending++;
   return saturated.connect();
 });
 const controllers=[new AbortController(),new AbortController()];
 const responses=controllers.map((controller,index)=>
   backupGET(new Request(request('/api/recovery',index===0?'admin':'foreignAdmin'),{signal:controller.signal})));
 try {
   for(let attempt=0;pending<2&&attempt<100;attempt++)await delay(10);
   assert.equal(pending,2);
   for(const controller of controllers)controller.abort();
   assert.deepEqual((await Promise.all(responses)).map(response=>response.status),[408,408]);
   assert.equal((await backupGET(request('/api/recovery','admin'))).status,503);
   for(let attempt=0;saturated.waitingCount>0&&attempt<100;attempt++)await delay(10);
   assert.equal(saturated.waitingCount,0);
   const next=await backupGET(request('/api/recovery','foreignAdmin'));
   assert.equal(next.status,200);
   await next.body?.cancel();
 } finally {
   for(const controller of controllers)controller.abort();
   connect.mock.restore();
   occupied.release();
   await saturated.end();
   await Promise.allSettled(responses);
 }
});
test('stalled backup transaction I/O frees both slots at the staging deadline',{timeout:5000},async context=>{
 const pool=getPool(), realConnect=pool.connect.bind(pool);
 const realTimeout=AbortSignal.timeout.bind(AbortSignal);
 const seen:string[]=[];
 let stages=0;
 const deadline=context.mock.method(AbortSignal,'timeout',(ms:number)=>realTimeout(ms===30_000?250:ms));
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length||stages===2)return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const query=client.query.bind(client);
   let stallRollback=false;
   context.mock.method(client,'query',(text:unknown,...args:unknown[])=>{
    if(text==='SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'&&stages<2){
     if(stages++===0){
      seen.push('staging isolation');
      return new Promise(()=>{});
     }
     stallRollback=true;
     return Promise.reject(new Error('Fixture read failed.'));
    }
    if(stallRollback&&text==='ROLLBACK'){
     seen.push(text as string);
     return new Promise(()=>{});
    }
    return Reflect.apply(query,undefined,[text,...args]);
   });
   return client;
  });
 });
 const stalled=await Promise.all([backupGET(request('/api/recovery','admin')),backupGET(request('/api/recovery','foreignAdmin'))]);
 assert.deepEqual(stalled.map(response=>response.status),[503,503]);
 assert.deepEqual(seen.sort(),['ROLLBACK','staging isolation']);
 connect.mock.restore();
 deadline.mock.restore();
 const next=await backupGET(request('/api/recovery','foreignAdmin'));
 assert.equal(next.status,200);
 assert.equal((await next.json()).companyId,second);
});
async function uploadBytes(id:string,line:string,bytes:Buffer,mime:string,filename:string,who='owner',extra:Record<string,string>={}){
 const version=(await view(id,who==='peer'?'owner':who)).report.version;
 const req=new Request(`${origin}/api/claims/${id}/receipts?lineId=${line}`,{method:'POST',headers:{Origin:origin,cookie:people[who].cookie,'x-claim-company':people[who].company,'x-claim-version':String(version),'x-claim-filename':encodeURIComponent(filename),'content-type':mime,...extra},body:new Uint8Array(bytes)});
 return upload(req,{params:Promise.resolve({reportId:id})});
}
before(async()=>{
 company=randomUUID();second=randomUUID();category=randomUUID();center=randomUUID();team=randomUUID();
 for(const [id,name] of [[company,'Claims B company'],[second,'Claims B isolated']]){await query('INSERT INTO companies(id,name,currency) VALUES($1,$2,$3)',[id,name,'EUR']);await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,1000)',[id]);}
 for(const [key,role,tenant] of [['owner','employee',company],['peer','employee',company],['manager','manager',company],['unassigned','manager',company],['finance','finance',company],['financePeer','finance',company],['admin','admin',company],['adminPeer','admin',company],['foreign','finance',second],['foreignAdmin','admin',second],['foreignQuota','employee',second]]){
  // Each fixture identity is an independent onboarding event, not a burst test.
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const response=await completeSyntheticSignup(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email:`batch-b-${key}@example.test`,name:`B ${key}`,password:'Synthetic-claims-password-123'})}));
  const cookie=response.headers.getSetCookie().map(s=>s.split(';')[0]).join('; '),body=await result(response);
  const id=key==='financePeer'?'ffffffff-ffff-4fff-8fff-ffffffffffff':randomUUID();people[key]={id,userId:body.user.id,cookie,company:tenant};await query('INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,$4)',[id,tenant,body.user.id,role]);
 }
 await query('INSERT INTO categories(id,company_id,name,threshold_minor) VALUES($1,$2,$3,$4)',[category,company,'Meals','5000']);
 await query('INSERT INTO cost_centers(id,company_id,name) VALUES($1,$2,$3)',[center,company,'Client services']);
 await query('INSERT INTO teams(id,company_id,name) VALUES($1,$2,$3)',[team,company,'Client team']);
 for(const key of ['owner','manager'])await query('INSERT INTO team_members(company_id,team_id,member_id,manager) VALUES($1,$2,$3,$4)',[company,team,people[key].id,key==='manager']);
});
beforeEach(async()=>{for(const p of Object.values(people))for(const key of [`member:${p.id}`,`claim-read:${p.id}`])await query('DELETE FROM request_limits WHERE key=$1',[createHash('sha256').update(key).digest('hex')]);});
after(async()=>{await Promise.all([getPool().end(),getCommentNoticeReservationPool().end()]);});

test('company CSV previews enforce byte and count quotas and expire without blocking backup',async()=>{
 const prefix=`preview-quota-${randomUUID()}`;
 const csv='report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes\ninvalid,Train,,,,,,,,,,Fictional preview';
 const preview=(key:string,who='owner')=>importPOST(request('/api/import',who,{
  type:'expenses',csv,
 },{'Idempotency-Key':`${prefix}-${key}`}));
 const seed=(count:number,bytes:number)=>query(`
  INSERT INTO csv_import_batches(id,company_id,created_by,import_type,idempotency_key,sha256,csv)
  SELECT gen_random_uuid(),$1,$2,'expenses',$3||'-seed-'||n,repeat('a',64),repeat('x',$5)
  FROM generate_series(1,$4::int) AS n`,[company,people.owner.id,prefix,count,bytes]);
 const removeFixtures=()=>query('DELETE FROM csv_import_batches WHERE idempotency_key LIKE $1',[`${prefix}-%`]);
 try {
  // Leave room for the request CSV alone. The parsed result also counts towards the quota.
  await seed(1,importPreviewQuota.bytes-Buffer.byteLength(csv));
  await result(await preview('byte-limit'),429);
  assert.equal((await query('SELECT count(*)::int AS n FROM csv_import_batches WHERE company_id=$1 AND idempotency_key LIKE $2',[company,`${prefix}-%`])).rows[0].n,1);
  const backup=await result(await backupGET(request('/api/recovery','admin')));
  assert.deepEqual(backup.tables.csv_import_batches,[]);
  await removeFixtures();

  await seed(importPreviewQuota.count-1,1);
  const candidates=['first','second'];
  const responses=await Promise.all(candidates.map(key=>preview(key)));
  assert.deepEqual(responses.map(response=>response.status).sort(),[200,429]);
  const full=await importPOST(request('/api/import','owner',{
   type:'expenses',csv:'This fixture would fail CSV header validation',
  },{'Idempotency-Key':`${prefix}-full`}));
  assert.equal(full.status,429,'a full count quota rejects a new preview before CSV inspection');
  const acceptedIndex=responses.findIndex(response=>response.ok);
  const accepted=await result(responses[acceptedIndex]);
  assert.equal(accepted.errorCount,1);
  const repeated=await result(await preview(candidates[acceptedIndex]));
  assert.equal(repeated.batchId,accepted.batchId,'repeating a key uses its existing quota slot');
  assert.equal((await result(await preview('other-company','foreignQuota'))).errorCount,1);
  await query("UPDATE csv_import_batches SET created_at=now()-interval '25 hours' WHERE id=$1",[accepted.batchId]);
  const renewed=await result(await preview(candidates[acceptedIndex]));
  assert.notEqual(renewed.batchId,accepted.batchId);
  assert.equal((await query('SELECT id FROM csv_import_batches WHERE id=$1',[accepted.batchId])).rowCount,0);
 } finally {
  await removeFixtures();
 }
});

test('expense CSV validation allows unrelated writes and apply rechecks draft eligibility',async context=>{
 const target=await create(),unrelated=await create();
 const draft=await add(target,{amount:'1.00'});
 const header='report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes';
 const validRow=`${target},Fixture Rail,2026-11-23,${category},Business visit,2.00,EUR,,,false,,Fictional expense`;
 const invalidCsv=[header,...Array.from({length:300},()=>validRow.replace(',false,',',invalid,'))].join('\n');
 const validCsv=[header,validRow].join('\n');
 const previewKey=randomUUID(),applyKey=randomUUID();
 const importRequest=(action:'preview'|'apply',csv:string,key:string)=>
  importPOST(request('/api/import','owner',{action,type:'expenses',csv},{'Idempotency-Key':key}));
 assert.equal((await result(await importRequest('preview',validCsv,applyKey))).valid,1);

 const started=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
 const readDraft=Promise.withResolvers<void>(),resumeApply=Promise.withResolvers<void>();
 const phases=new AsyncLocalStorage<'preview'|'apply'>();
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 let previewReads=0,applyReads=0;
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length||!phases.getStore())return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const read=client.query.bind(client),release=client.release.bind(client);
   const mocked=context.mock.method(client,'query',async(sql:unknown,...args:unknown[])=>{
    if(typeof sql==='string'&&sql.includes('FROM expense_reports')){
     if(phases.getStore()==='preview'){
      previewReads++;
      if(previewReads===1){started.resolve();await resume.promise;}
     }else if(phases.getStore()==='apply'&&applyReads++===0){
      const reports=await Reflect.apply(read,undefined,[sql,...args]);
      readDraft.resolve();
      await resumeApply.promise;
      return reports;
     }
    }
    return Reflect.apply(read,undefined,[sql,...args]);
   });
   client.release=(error?:Error|boolean)=>{
    mocked.mock.restore();
    client.release=release;
    release(error);
   };
   return client;
  });
 });
 const pending:Promise<unknown>[]=[];
 try{
  const preview=phases.run('preview',()=>importRequest('preview',invalidCsv,previewKey));
  pending.push(preview);
  await Promise.race([started.promise,preview.then(()=>assert.fail('Preview finished before the validation gate'))]);
  const current=await view(unrelated);
  const write=mutate({action:'title',reportId:unrelated,version:current.report.version,title:'Edited during CSV validation'});
  pending.push(write);
  assert.equal(await Promise.race([write.then(()=>true),delay(3000,false,{ref:false})]),true,
   'the unrelated report update completes while preview validation is paused');
  resume.resolve();
  assert.equal((await result(await preview)).errorCount,300);
  assert.equal(previewReads,1,'preview reads the requested drafts in one batch');

  const apply=phases.run('apply',()=>importRequest('apply',validCsv,applyKey));
  pending.push(apply);
  await Promise.race([readDraft.promise,apply.then(()=>assert.fail('Apply finished before reading the editable draft'))]);
  const submit=mutate({action:'submit',reportId:target,version:draft.report.version});
  pending.push(submit);
  assert.equal(await Promise.race([submit.then(()=>true),delay(3000,false,{ref:false})]),true,
   'the draft can be submitted before the apply write transaction');
  resumeApply.resolve();
  await result(await apply,409);
  const submitted=await view(target);
  assert.equal(submitted.report.state,'submitted');
  assert.deepEqual(submitted.lines.map((line:{id:string})=>line.id),draft.lines.map((line:{id:string})=>line.id));
  assert.equal((await query('SELECT status FROM csv_import_batches WHERE company_id=$1 AND idempotency_key=$2',[company,applyKey])).rows[0].status,'previewed');
 }finally{
  resume.resolve();
  resumeApply.resolve();
  await Promise.allSettled(pending);
  connect.mock.restore();
  await query('DELETE FROM csv_import_batches WHERE company_id=$1 AND idempotency_key=ANY($2::text[])',[company,[previewKey,applyKey]]);
  const report=(await view(target)).report;
  // Withdraw through the application so the fixture's pending approval notice is retired.
  if(report.state==='submitted')await mutate({action:'withdraw',reportId:target,version:report.version});
 }
});

test('employee CSV lookup checks existing invitations after Unicode case folding',async()=>{
 const inviteId=randomUUID(),key=randomUUID(),domain='@example.invalid';
 const email=`\u0130${'a'.repeat(253-domain.length)}${domain}`;
 await query(`INSERT INTO invitations(id,company_id,email,role,token_hash,invited_by,expires_at)
  VALUES($1,$2,$3,'employee',$4,$5,now()+interval '1 day')`,
  [inviteId,company,email.toLowerCase(),createHash('sha256').update(inviteId).digest('hex'),people.admin.id]);
 try{
  const preview=await result(await importPOST(request('/api/import','admin',{
   type:'employees',csv:`email,role,team_id\n${email},employee,`,
  },{'Idempotency-Key':key})));
  assert.deepEqual(preview.rows[0].errors,['This email already has a member or open invitation.']);
 }finally{
  await query('DELETE FROM csv_import_batches WHERE company_id=$1 AND idempotency_key=$2',[company,key]);
  await query('DELETE FROM invitations WHERE company_id=$1 AND id=$2',[company,inviteId]);
 }
});

async function withCommentMailFixture(
 run:(aws:Awaited<ReturnType<typeof startAwsFixture>>)=>Promise<void>,
 options?:Parameters<typeof startAwsFixture>[0],
) {
 const aws=await startAwsFixture(options);
 const environment={...aws.environment,NODE_ENV:'production'};
 const previous=Object.entries(environment).map(([key,value])=>[key,process.env[key],value] as const);
 for(const [key,,value] of previous)process.env[key]=value;
 try { await run(aws); }
 finally {
  for(const [key,value] of previous){
   if(value===undefined)delete process.env[key];
   else process.env[key]=value;
  }
  await aws.close();
 }
}

test('finance audience shares the approval budget and retires unsent notices before delivery',async()=>{
 const reportId=await create();
 await add(reportId,{amount:'2.00'});
 const advance=async()=>{
  const submitted=await mutate({action:'submit',reportId,version:(await view(reportId)).report.version});
  const revision=submitted.revision as number;
  await mutate({action:'start_review',reportId,version:(await view(reportId,'manager')).report.version,revision},'manager');
  const decision=await mutate({action:'decide',reportId,version:(await view(reportId,'manager')).report.version,
   revision,stage:'manager',decision:'approved'},'manager');
  assert.equal(decision.state,'finance_review');
  return `decision:${reportId}:${revision}:manager:`;
 };
 const withdraw=async()=>mutate({action:'withdraw',reportId,version:(await view(reportId)).report.version});
 const notices=(prefix:string)=>query<{id:string;event_key:string;status:string;attempts:number;managed_phase:string|null;receipt_started:boolean}>(`
  SELECT id,event_key,status,attempts,managed_phase,approval_receipt_started_at IS NOT NULL AS receipt_started
  FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2 ORDER BY event_key
 `,[company,`${prefix}%`]);
 const {rows:backlog}=await query<{id:string;report_id:string}>(`
  WITH reports AS (
   INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision)
   SELECT gen_random_uuid(),$1,$2,'Synthetic approval backlog','EUR','submitted',1
   FROM generate_series(1,99) RETURNING id
  ), approvals AS (
   INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id)
   SELECT gen_random_uuid(),$1,id,1,'manager',$3 FROM reports RETURNING id,report_id
  ), jobs AS (
   INSERT INTO delivery_jobs(id,company_id,event_key,payload,next_at)
   SELECT gen_random_uuid(),$1,'approval:' || id::text,$4,'infinity' FROM approvals RETURNING id,event_key
  )
  SELECT jobs.id,approvals.report_id FROM jobs JOIN approvals ON jobs.event_key='approval:' || approvals.id::text
 `,[company,people.owner.id,people.manager.id,seal({to:'backlog@example.invalid',subject:'Fixture',text:'Fixture'})]);
 const finance=people.finance;
 const {rows:[account]}=await query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[finance.userId]);
 const recipient='finance-notice@example.invalid';
 try {
  await query('UPDATE auth_user SET email=$1 WHERE id=$2',[recipient,finance.userId]);
  const obsoletePrefix=await advance();
  const {rows:first}=await notices(obsoletePrefix);
  assert.deepEqual(first.map(job=>[job.event_key,job.status]),[[obsoletePrefix+finance.id,'pending']]);
  const waiting=await result(await GET(request('/api/claims?queue=mine','financePeer')));
  assert.ok(waiting.reports.some((report:{id:string})=>report.id===reportId));

  const failedId=randomUUID();
  await query(`INSERT INTO delivery_jobs(id,company_id,event_key,payload,status) VALUES($1,$2,$3,$4,'failed')`,
   [failedId,company,obsoletePrefix+people.financePeer.id,seal({to:'finance-peer@example.invalid',subject:'Fixture',text:'Fixture'})]);
  await result(await settingsPOST(request('/api/settings','admin',{action:'retryDelivery',id:failedId})),409);
  await withdraw();
  assert.deepEqual((await notices(obsoletePrefix)).rows.map(job=>[job.status,job.attempts]),[['cancelled',0],['cancelled',0]]);

  // Represent an outstanding unsent row from an older deployment.
  await query("UPDATE delivery_jobs SET status='pending',next_at='-infinity',created_at='2001-01-01' WHERE id=$1",[first[0].id]);
  const currentPrefix=await advance();
  const {rows:current}=await notices(currentPrefix);
  assert.deepEqual(current.map(job=>[job.event_key,job.status]),[[currentPrefix+finance.id,'pending']]);
  await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[current[0].id]);

  await withCommentMailFixture(async aws=>{
   assert.equal((await runJobs(fetch,1,'company')).processed,1);
   assert.deepEqual(aws.emailRequests.map(({key})=>key),['claim-'+current[0].id]);
   assert.equal((await notices(obsoletePrefix)).rows[0].status,'cancelled');
   const {rows:[reserved]}=await notices(currentPrefix);
   assert.deepEqual([reserved.status,reserved.managed_phase,reserved.receipt_started],['retry','unknown',true]);

   await withdraw();
   assert.equal((await notices(currentPrefix)).rows[0].status,'retry');
   await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[reserved.id]);
   assert.equal((await runJobs(fetch,1,'company')).processed,1);
   assert.deepEqual(aws.receiptReads,['claim-'+reserved.id]);
   assert.equal(aws.emailRequests.length,1);
   assert.equal((await notices(currentPrefix)).rows[0].status,'provider_accepted');
  },{emailResponses:['lost']});
 } finally {
  await query('UPDATE auth_user SET email=$1 WHERE id=$2',[account.email,finance.userId]);
  await query('DELETE FROM delivery_jobs WHERE id=ANY($1)',[backlog.map(job=>job.id)]);
  await query('DELETE FROM report_approvals WHERE company_id=$1 AND report_id=ANY($2)',[company,backlog.map(job=>job.report_id)]);
  await query('DELETE FROM expense_reports WHERE company_id=$1 AND id=ANY($2)',[company,backlog.map(job=>job.report_id)]);
 }
});

test('another app process shares backup limits and admits an unrelated company',async()=>{
 const crossCompanyMembership=randomUUID();
 await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'admin')",
   [crossCompanyMembership,second,people.admin.userId]);
 const first=await backupGET(request('/api/recovery','admin'));
 assert.equal(first.status,200);
 try{
  const cases=[
   [people.adminPeer,company],
   [people.admin,second],
   [people.foreignAdmin,second],
  ].map(([person,tenant])=>({cookie:(person as Person).cookie,tenant}));
  const runner=`
   import {GET} from './app/api/recovery/route.ts';
   import {getPool} from './db/client.ts';
   const results=[];
   try {
    for(const {cookie,tenant} of JSON.parse(process.env.CLAIM_BACKUP_TEST_CASES)){
     const response=await GET(new Request('http://127.0.0.1:3000/api/recovery',{
      headers:{Cookie:cookie,'x-claim-company':tenant,Origin:'http://127.0.0.1:3000'},
     }));
     const record=await response.json();
     results.push([response.status,record.companyId??null]);
    }
    console.log(JSON.stringify(results));
   } finally { await getPool().end(); }
  `;
  const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',runner],{
   env:{...process.env,CLAIM_BACKUP_TEST_CASES:JSON.stringify(cases)},timeout:12_000,
  });
  assert.deepEqual(JSON.parse(stdout.trim()),[[503,null],[503,null],[200,second]]);
 }finally{
  await first.body?.cancel();
  await query('DELETE FROM memberships WHERE id=$1',[crossCompanyMembership]);
 }
});

test('cancelling after a reservation commit releases its slot without the commit acknowledgement',async context=>{
 const pool=getPool(),connect=pool.connect.bind(pool);
 const controller=new AbortController();
 const committed=Promise.withResolvers<void>(),acknowledge=Promise.withResolvers<void>();
 let holdNext=true;
 const intercepted=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length||!holdNext)return Reflect.apply(connect,undefined,args);
  holdNext=false;
  return connect().then(client=>{
   const query=client.query.bind(client);
   context.mock.method(client,'query',async (statement:unknown,...args:unknown[])=>{
    const response=await Reflect.apply(query,undefined,[statement,...args]);
    if(statement==='COMMIT'){
     committed.resolve();
     await acknowledge.promise;
    }
    return response;
   });
   return client;
  });
 });
 const cancelled=backupGET(new Request(request('/api/recovery','admin'),{signal:controller.signal}));
 try{
  await Promise.race([committed.promise,cancelled.then(()=>assert.fail('Expected the lease COMMIT to remain unacknowledged'))]);
  controller.abort();
  await result(await cancelled,408);
  const next=await backupGET(request('/api/recovery','adminPeer'));
  assert.equal(next.status,200);
  await next.body?.cancel();
 }finally{
  intercepted.mock.restore();
  controller.abort();
  acknowledge.resolve();
  await Promise.allSettled([cancelled]);
 }
});

test('cancelling both queued staging checkouts releases committed backup leases',async context=>{
 const pool=getPool(),connect=pool.connect.bind(pool);
 const waitingPool=new Pool({...pool.options,max:1,connectionTimeoutMillis:500});
 const occupied=await waitingPool.connect();
 const requests=new AsyncLocalStorage<{checkouts:number}>();
 const queued=Promise.withResolvers<void>();
 let waiting=0;
 const intercepted=context.mock.method(pool,'connect',(...args:unknown[])=>{
  const state=requests.getStore();
  if(args.length||!state||state.checkouts++!==1)return Reflect.apply(connect,undefined,args);
  const checkout=waitingPool.connect();
  if(++waiting===2)queued.resolve();
  return checkout;
 });
 const controllers=[new AbortController(),new AbortController()];
 const actors=['admin','foreignAdmin'];
 const third=randomUUID();
 await query("INSERT INTO companies(id,name,currency) VALUES($1,'Independent backup fixture','EUR')",[third]);
 await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'admin')",
  [randomUUID(),third,people.finance.userId]);
 const pending=controllers.map((controller,i)=>requests.run({checkouts:0},()=>
  backupGET(new Request(request('/api/recovery',actors[i]),{signal:controller.signal}))));
 const independent=()=>backupGET(request('/api/recovery','finance',undefined,{'x-claim-company':third}));
 try{
  await Promise.race([queued.promise,Promise.all(pending).then(()=>assert.fail('Both staging checkouts should be pending'))]);
  assert.equal((await query('SELECT count(*)::int AS leases FROM backup_leases')).rows[0].leases,2);
  controllers.forEach(controller=>controller.abort());
  assert.deepEqual((await Promise.all(pending)).map(response=>response.status),[408,408]);
  const admitted=await independent();
  assert.equal(admitted.status,200);
  await admitted.body?.cancel();
 }finally{
  intercepted.mock.restore();
  controllers.forEach(controller=>controller.abort());
  occupied.release();
  await waitingPool.end();
  await Promise.allSettled(pending);
 }
});

test('continued reads cannot extend the deadline for a backup download',async context=>{
 const third=randomUUID();
 await query("INSERT INTO companies(id,name,currency) VALUES($1,'Download deadline fixture','EUR')",[third]);
 await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'admin')",
   [randomUUID(),third,people.finance.userId]);
 const timer=setTimeout;
 const deadline=context.mock.method(globalThis,'setTimeout',
   (callback:(...args:unknown[])=>void,milliseconds:number,...args:unknown[])=>
     timer(callback,milliseconds===120000?550:milliseconds===30000?425:milliseconds,...args));
 const readers:ReadableStreamDefaultReader<Uint8Array>[]=[];
 const thirdRequest=()=>backupGET(request('/api/recovery','finance',undefined,{'x-claim-company':third}));
 try{
  for(const actor of ['admin','foreignAdmin']){
   const response=await backupGET(request('/api/recovery',actor));
   assert.equal(response.status,200);
   assert.ok(response.body);
   readers.push(response.body.getReader());
  }
  for(const reader of readers)assert.equal((await reader.read()).done,false);
  await delay(260);
  for(const reader of readers)assert.equal((await reader.read()).done,false);
  assert.equal((await thirdRequest()).status,503);
  await delay(330);
  for(const reader of readers)await assert.rejects(reader.read(),/backup download timed out/);
  const admitted=await thirdRequest();
  assert.equal(admitted.status,200);
  await admitted.body?.cancel();
 }finally{
  deadline.mock.restore();
  await Promise.allSettled(readers.map(reader=>reader.cancel()));
 }
});

test('an aborted backup stops waiting in PostgreSQL before the backup slot reopens',{timeout:18000},async()=>{
 const lock=await getPool().connect();
 const independent=await getPool().connect();
 const controller=new AbortController();
 let pending:Promise<Response>|undefined;
 const waitingForReceipts=async ()=>(await independent.query<{pid:number}>(`
  SELECT pid FROM pg_locks WHERE relation='receipts'::regclass
    AND mode='AccessShareLock' AND NOT granted
 `)).rows.map(row=>row.pid);
 try{
  await lock.query('BEGIN');
  await lock.query('LOCK TABLE receipts IN ACCESS EXCLUSIVE MODE');
  pending=backupGET(new Request(request('/api/recovery','admin'),{signal:controller.signal}));
  let waiting:number[]=[];
  for(let attempt=0;attempt<100&&!waiting.length;attempt++){
   waiting=await waitingForReceipts();
   if(!waiting.length)await delay(20);
  }
  assert.equal(waiting.length,1);
  const abandoned=waiting[0];
  controller.abort();
  await result(await pending,408);
  await result(await backupGET(request('/api/recovery','adminPeer')),503);
  // Hold the table lock until the abandoned database-side statement stops waiting.
  // Closing the client alone does not prove PostgreSQL released its work.
  for(let attempt=0;attempt<110&&waiting.includes(abandoned);attempt++){
   await delay(100);
   waiting=await waitingForReceipts();
  }
  assert.ok(!waiting.includes(abandoned),'PostgreSQL must stop the abandoned receipt query while the table is still locked');
 }finally{
  controller.abort();
  await lock.query('ROLLBACK');
  lock.release();
  independent.release();
  if(pending)await Promise.allSettled([pending]);
 }
 const surviving=await result(await backupGET(request('/api/recovery','foreignAdmin')));
 assert.equal(surviving.companyId,second);
 for(let retry=0;retry<10;retry++){
  const backup=await backupGET(request('/api/recovery','admin'));
  if(backup.status===200){assert.equal((await result(backup)).companyId,company);return;}
  assert.equal(backup.status,503);
  await delay(100);
 }
 assert.fail('The original company did not recover its backup slot after PostgreSQL stopped the query');
});

const companyCount=async ()=>(await query<{n:number}>('SELECT count(*)::int AS n FROM companies')).rows[0].n;
const restoreBusy='Company restores are busy. Try again shortly.';

async function holdRestore(who:string,controller:AbortController,retryBusy=false){
 for(let attempt=0;;attempt++){
  const started=Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const cancelled=Promise.withResolvers<void>();
  const body=new ReadableStream<Uint8Array>({
   pull(stream){started.resolve(stream);},
   cancel(){cancelled.resolve();return new Promise<void>(()=>{});},
  },{highWaterMark:0});
  const options={method:'POST',headers:request('/api/recovery',who).headers,body,signal:controller.signal,duplex:'half' as const};
  const response=restorePOST(new Request(origin+'/api/recovery',options));
  const outcome=await Promise.race([started.promise,response]);
  if(!(outcome instanceof Response))return {response,cancelled:cancelled.promise,close:()=>outcome.close()};
  assert.ok(retryBusy&&attempt<40,'Expected the restore to start reading');
  assert.equal((await result(outcome,503)).error,restoreBusy);
  // PostgreSQL releases transaction locks as it closes the cancelled session.
  await delay(25);
 }
}

test('restore admission rejects unread bodies across app processes and frees both slots',{timeout:20000},async()=>{
 const third=randomUUID(),membership=randomUUID();
 await query("INSERT INTO companies(id,name,currency) VALUES($1,'Restore admission fixture','EUR')",[third]);
 await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'admin')",[membership,third,people.foreignAdmin.userId]);
 const controllers=Array.from({length:4},()=>new AbortController());
 const pending:Promise<Response>[]=[];
 try {
  const count=await companyCount();
  const backup=await result(await backupGET(request('/api/recovery','admin')));
  const first=await holdRestore('admin',controllers[0]);
  pending.push(first.response);
  let pulls=0;
  const body=new ReadableStream<Uint8Array>({pull(stream){pulls++;stream.close();}},{highWaterMark:0});
  const options={method:'POST',headers:request('/api/recovery','adminPeer').headers,body,duplex:'half' as const};
  const sameCompany=new Request(origin+'/api/recovery',options);
  assert.equal((await result(await restorePOST(sameCompany),503)).error,restoreBusy);
  assert.equal(pulls,0);
  assert.equal(sameCompany.bodyUsed,false);
  const second=await holdRestore('foreignAdmin',controllers[1]);
  pending.push(second.response);
  const runner=`
   import {POST} from './app/api/recovery/route.ts';
   import {getPool} from './db/client.ts';
   try {
    const {cookie,tenant}=JSON.parse(process.env.CLAIM_RESTORE_TEST_CASE);
    let pulls=0;
    const body=new ReadableStream({pull(stream){pulls++;stream.close();}},{highWaterMark:0});
    const incoming=new Request('http://127.0.0.1:3000/api/recovery',{
     method:'POST',duplex:'half',body,
     headers:{Cookie:cookie,'x-claim-company':tenant,Origin:'http://127.0.0.1:3000'},
    });
    const response=await POST(incoming);
    const {error}=await response.json();
    console.log(JSON.stringify({status:response.status,error,pulls,bodyUsed:incoming.bodyUsed}));
   } finally { await getPool().end(); }
  `;
  const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',runner],{
   env:{...process.env,CLAIM_RESTORE_TEST_CASE:JSON.stringify({cookie:people.foreignAdmin.cookie,tenant:third})},timeout:12_000,
  });
  assert.deepEqual(JSON.parse(stdout.trim()),{status:503,error:restoreBusy,pulls:0,bodyUsed:false});
  assert.equal(await companyCount(),count);

  controllers[0].abort();
  controllers[1].abort();
  for(const hold of [first,second]){
   await result(await hold.response,408);
   await hold.cancelled;
  }
  assert.equal(await companyCount(),count);

  const reopenedFirst=await holdRestore('adminPeer',controllers[2],true);
  pending.push(reopenedFirst.response);
  const reopenedSecond=await holdRestore('foreignAdmin',controllers[3],true);
  pending.push(reopenedSecond.response);
  for(const hold of [reopenedFirst,reopenedSecond])hold.close();
  for(const hold of [reopenedFirst,reopenedSecond])await result(await hold.response,400);
  assert.equal(await companyCount(),count);

  const restored=await result(await restorePOST(request('/api/recovery','adminPeer',backup)));
  assert.equal(restored.restored,true);
  assert.equal(await companyCount(),count+1);
 } finally {
  for(const controller of controllers)controller.abort();
  await Promise.allSettled(pending);
  await query('DELETE FROM memberships WHERE id=$1',[membership]);
  await query('DELETE FROM companies WHERE id=$1',[third]);
 }
});
test('restore deadline cancels a stalled upload and reopens the same company slot',{timeout:5000},async context=>{
 const deadline=new AbortController(),upload=new AbortController();
 const realTimeout=AbortSignal.timeout.bind(AbortSignal);
 const timeout=context.mock.method(AbortSignal,'timeout',(ms:number)=>ms===120_000?deadline.signal:realTimeout(ms));
 const count=await companyCount();
 try {
  const stalled=await holdRestore('admin',upload);
  deadline.abort(new DOMException('Fixture deadline reached','TimeoutError'));
  const failure=await result(await stalled.response,503);
  assert.match(failure.error,/restore timed out/i);
  await stalled.cancelled;
 } finally {
  timeout.mock.restore();
  upload.abort();
 }
 assert.equal(await companyCount(),count);
 const retry=new AbortController();
 try {
  const reopened=await holdRestore('admin',retry,true);
  reopened.close();
  await result(await reopened.response,400);
  assert.equal(await companyCount(),count);
 } finally {
  retry.abort();
 }
});

test('restore returns success when the commit acknowledgement arrives after the request deadline',{timeout:10000},async context=>{
 const backup=await result(await backupGET(request('/api/recovery','admin')));
 const count=await companyCount();
 const deadline=new AbortController();
 const committed=Promise.withResolvers<void>(),acknowledge=Promise.withResolvers<void>();
 const realTimeout=AbortSignal.timeout.bind(AbortSignal);
 const timeout=context.mock.method(AbortSignal,'timeout',(ms:number)=>ms===120_000?deadline.signal:realTimeout(ms));
 const pool=getPool(),connect=pool.connect.bind(pool);
 const intercepted=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length)return Reflect.apply(connect,undefined,args);
  return connect().then(client=>{
   const query=client.query.bind(client),release=client.release.bind(client);
   const mocked=context.mock.method(client,'query',async (statement:unknown,...args:unknown[])=>{
    const response=await Reflect.apply(query,undefined,[statement,...args]);
    if(statement==='COMMIT'){
     committed.resolve();
     await acknowledge.promise;
    }
    return response;
   });
   context.mock.method(client,'release',(error?:Error|boolean)=>{mocked.mock.restore();release(error);});
   return client;
  });
 });
 const response=restorePOST(request('/api/recovery','admin',backup));
 try {
  await Promise.race([committed.promise,response.then(()=>assert.fail('Expected the restore commit acknowledgement to be held'))]);
  assert.equal(await companyCount(),count+1);
  deadline.abort(new DOMException('Fixture deadline reached','TimeoutError'));
  const settled=await Promise.race([response.then(()=>true),delay(0,false)]);
  assert.equal(settled,false);
  acknowledge.resolve();
  const restored=await result(await response);
  assert.equal(restored.restored,true);
  assert.equal(await companyCount(),count+1);
 } finally {
  acknowledge.resolve();
  intercepted.mock.restore();
  timeout.mock.restore();
  await Promise.allSettled([response]);
 }
});

test('recipe exact money: half-even ties, ISO exponents, 12-digit rates and 18-digit fractions',()=>{
 assert.equal(exponent('JPY'),0);assert.equal(exponent('EUR'),2);assert.equal(exponent('BHD'),3);
 assert.equal(amountMinor('0.01','EUR'),1n);assert.equal(amountMinor('1.5','EUR'),150n);assert.throws(()=>amountMinor('1.005','EUR'),/EUR allows at most 2 decimal places/);assert.throws(()=>amountMinor('0.5','JPY'),/JPY allows at most 0 decimal places/);
 assert.equal(amountMinor('90071992547409.93','EUR'),9007199254740993n);
 assert.equal(convertExpense(100n,'0.0065','JPY','EUR'),65n);
 assert.equal(convertExpense(105n,'1','EUR','JPY'),1n);assert.equal(convertExpense(150n,'1','EUR','JPY'),2n);assert.equal(convertExpense(250n,'1','EUR','JPY'),2n);
 assert.equal(convertExpense(1234n,'2','BHD','EUR'),247n);
 assert.equal(convertExpense(100n,'0.005','EUR','USD'),0n);assert.equal(convertExpense(300n,'0.005','EUR','USD'),2n);
 assert.equal(rateScaled('1.123456789012'),1123456789012n);assert.equal(convertExpense(9007199254740993n,'1.000000000001','EUR','USD'),9007199254750000n);
 assert.equal(roundHalfEven(5n,2n),2n);assert.equal(roundHalfEven(7n,2n),4n);
 assert.throws(()=>amountMinor('1.1234567890123456789','EUR'));assert.throws(()=>rateScaled('1.1234567890123'));assert.throws(()=>rateScaled('0'));assert.throws(()=>convertExpense(MAX_MINOR,'2','EUR','USD'));assert.throws(()=>amountMinor('1e5','EUR'));assert.throws(()=>exponent('BAD'));
 assert.equal(normalizeMerchant(' North Star, Coffee! '),'north star coffee');assert.throws(()=>calendarDate('2026-02-29'));
});

test('OCR monetary candidates preserve thousands and decimal punctuation without product-word currencies',()=>{
 const line=(text:string)=>({text,words:text.split(/\s+/).map(word=>({text:word,confidence:95}))});
 const dollars=extractReceipt([line('SHOP'),line('LARGE CUP 3.50'),line('TOTAL $1,234.56'),line('THANK YOU ALL')],'en-CA','CAD');assert.equal(dollars.amount.value,'1234.56');assert.equal(dollars.currency.value,'CAD');assert.equal(dollars.currency.state,'uncertain');
 assert.equal(extractReceipt([line('TOTALE EUR 1.234,56')]).amount.value,'1234.56');assert.equal(extractReceipt([line('TOTAL JPY 1,500')]).amount.value,'1500');
});

test('empty expense removal is soft and removed evidence stays stored but out of the frozen report',async()=>{
 const id=await create(),empty=await add(id,{merchant:'',expenseDate:'',categoryId:'',purpose:'',amount:'',currency:'EUR'}),removedLine=empty.lines[0].id,image=await readFile(new URL('fixtures/coffee.png',import.meta.url));
 const receipt=await result(await uploadBytes(id,removedLine,image,'image/png','removed-line.png'),201);
 const downloadReceipt=()=>download(request('/api/receipts/'+receipt.id),{params:Promise.resolve({id:receipt.id})});
 const activeReceipt=await downloadReceipt();assert.equal(activeReceipt.status,200);assert.deepEqual(Buffer.from(await activeReceipt.arrayBuffer()),image);
 await mutate({action:'remove_line',reportId:id,version:(await view(id)).report.version,lineId:removedLine});
 assert.equal((await downloadReceipt()).status,404);
 assert.equal((await view(id)).lines.length,0);assert.equal((await view(id)).receipts.length,0);assert.equal((await query('SELECT count(*)::int AS n FROM receipts WHERE id=$1',[receipt.id])).rows[0].n,1);await result(await uploadBytes(id,removedLine,image,'image/png','removed-after-removal.png'),404);await mutate({action:'submit',reportId:id,version:(await view(id)).report.version},'owner',409);
 const valid=await add(id,{amount:'2.00'});
 const frozenBytes=await sharp(image).resize(134).png().toBuffer();
 const frozenReceipt=await result(await uploadBytes(id,valid.lines[0].id,frozenBytes,'image/png','frozen.png'),201);
 await mutate({action:'submit',reportId:id,version:(await view(id)).report.version});
 const frozen=async ()=>(await query<{snapshot:{lines:Array<{id:string}>;receipts:Array<{id:string}>};sha256:string}>(
  'SELECT snapshot,sha256 FROM report_revisions WHERE report_id=$1',[id],
 )).rows[0];
 const before=await frozen();
 assert.deepEqual(before.snapshot.lines.map(line=>line.id),[valid.lines[0].id]);
 assert.deepEqual(before.snapshot.receipts.map(evidence=>evidence.id),[frozenReceipt.id]);
 assert.equal((await query('SELECT count(*)::int AS n FROM receipts WHERE id=$1',[receipt.id])).rows[0].n,1);
 await query(`
  INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
  SELECT gen_random_uuid(),$1,$2,'upgrade-fixture.png','image/png',$3,$4,$5,$6
  FROM generate_series(1,500-(SELECT count(*)::int FROM receipts WHERE company_id=$1 AND uploaded_by=$6))
 `,[company,removedLine,image.length,receipt.sha256,image,people.owner.userId]);
 const fresh=await create();
 const freshLine=(await add(fresh,{amount:'3.00',merchant:'Quota recovery fixture'})).lines[0].id;
 const denied=await result(await uploadBytes(fresh,freshLine,image,'image/png','at-limit.png'),413);
 assert.equal(denied.error,'You have reached your receipt storage limit.');
 const cleanup=await result(await settingsPOST(request('/api/settings','admin',{action:'reclaimDraftReceipts',confirm:true})));
 assert.equal(cleanup.reclaimed.receipts,499);
 assert.equal((await query('SELECT id FROM receipts WHERE id=$1',[receipt.id])).rowCount,0);
 assert.equal((await query('SELECT id FROM receipt_jobs WHERE receipt_id=$1',[receipt.id])).rowCount,0);
 assert.deepEqual(await frozen(),before);
 assert.deepEqual((await query('SELECT original FROM receipts WHERE id=$1',[frozenReceipt.id])).rows[0].original,frozenBytes);
 const freshBytes=await sharp(image).resize(141).png().toBuffer();
 await result(await uploadBytes(fresh,freshLine,freshBytes,'image/png','after-cleanup.png'),201);
});

test('OCR Use fills only empty fields and records per-field provenance',async()=>{
 const id=await create(),created=await add(id,{merchant:'User-set merchant',expenseDate:'',amount:'',currency:'EUR',rate:'',rateDate:''}),line=created.lines[0],image=await readFile(new URL('fixtures/coffee.png',import.meta.url)),receipt=await result(await uploadBytes(id,line.id,image,'image/png','ocr-use.png'),201);
 const extraction={merchant:{value:'OCR merchant',confidence:96,state:'ok'},date:{value:'2026-11-21',confidence:91,state:'ok'},amount:{value:'5.00',confidence:94,state:'ok'},currency:{value:'EUR',confidence:90,state:'ok'}};await query('UPDATE receipt_jobs SET status=\'ok\',result=$1 WHERE receipt_id=$2',[JSON.stringify(extraction),receipt.id]);
 await mutate({action:'apply_ocr',reportId:id,version:(await view(id)).report.version,lineId:line.id,receiptId:receipt.id,fields:['merchant','date','amount','currency']});let after=await view(id);assert.equal(after.lines[0].merchant,'User-set merchant');assert.equal(after.lines[0].expense_date.toISOString?.().slice(0,10)??String(after.lines[0].expense_date).slice(0,10),'2026-11-21');assert.equal(after.lines[0].original_amount,'5.00');assert.equal(after.lines[0].original_currency,'EUR');
 await mutate({action:'line',reportId:id,version:after.report.version,lineId:line.id,merchant:'User-set merchant',expenseDate:'2026-11-21',categoryId:category,purpose:'Client meeting',amount:'6.00',currency:'EUR'});after=await view(id);await mutate({action:'apply_ocr',reportId:id,version:after.report.version,lineId:line.id,receiptId:receipt.id,fields:['amount']});assert.equal((await view(id)).lines[0].original_amount,'6.00');assert.equal((await query("SELECT count(*)::int AS n FROM expense_line_edits WHERE line_id=$1 AND source='ocr' AND field='amount'",[line.id])).rows[0].n,1);
});

test('draft reports persist every line field and freeze decimal FX, date, exponents and conversion',async()=>{
 reportId=await create();let v=await add(reportId,{currency:'BHD',amount:'1.234',rate:'2.000000000001',rateDate:'2026-11-23'});lineId=v.lines[0].id;
 const line=v.lines[0];assert.equal(line.original_minor,'1234');assert.equal(line.company_minor,'247');assert.equal(line.rate_scaled,'2000000000001');assert.equal(line.rate_precision,12);assert.equal(line.rounding,'half-even');assert.equal(line.original_amount,'1.234');assert.equal(line.original_exponent,3);assert.equal(line.company_exponent,2);assert.equal(line.rate_date.slice(0,10),'2026-11-23');assert.equal(line.entered_by,people.owner.userId);assert.equal(line.category_id,category);assert.equal(line.cost_center_id,center);assert.equal(line.billable,true);assert.equal(line.notes,'No real expense');assert.equal(line.purpose,'Client meeting');
 const precisionId=await create(),precisionView=await view(precisionId);await mutate({action:'line',reportId:precisionId,version:precisionView.report.version,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'precision',amount:'10.005',currency:'EUR'},'owner',400);await mutate({action:'line',reportId:precisionId,version:precisionView.report.version,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'precision',amount:'10.5',currency:'EUR'});assert.equal((await view(precisionId)).lines[0].original_amount,'10.50');
 await query("UPDATE companies SET currency='JPY' WHERE id=$1",[company]);v=await view();assert.equal(v.report.currency,'EUR');assert.equal(v.lines[0].company_minor,'247');assert.equal(v.lines[0].rate,'2.000000000001');await query("UPDATE companies SET currency='EUR' WHERE id=$1",[company]);
 await mutate({action:'title',reportId,version:1,title:'stale'},'owner',409);
 await add(reportId,{lineId,amount:'18.40',currency:'EUR',rate:'',rateDate:''});
 assert.equal((await query('SELECT count(*)::int n FROM expense_line_edits WHERE line_id=$1',[lineId])).rows[0].n,2);
 const before=(await view()).report.version;
 const simultaneous=await Promise.all(['A','B'].map(title=>POST(request('/api/claims','owner',{action:'title',reportId,version:before,title}))));assert.deepEqual(simultaneous.map(r=>r.status).sort(),[200,409]);
});

test('routes and downloads enforce own/team/company access, same origin, active membership and rate limits',async()=>{
 for(const who of ['manager','finance','admin'])assert.equal((await GET(request('/api/claims?id='+reportId,who))).status,404);
 await ask();
 for(const who of ['owner','manager','finance','admin'])assert.equal((await view(reportId,who)).report.id,reportId);
 for(const who of ['peer','unassigned'])assert.equal((await GET(request('/api/claims?id='+reportId,who))).status,404);
 assert.equal((await GET(request('/api/claims?id='+reportId,'foreign',undefined,{'x-claim-company':company}))).status,403);
 await mutate({action:'title',reportId,version:(await view()).report.version,title:'not mine'},'manager',403);
 assert.equal((await POST(request('/api/claims','owner',{action:'create',title:'cross-site'},{Origin:'https://evil.test'}))).status,403);
 assert.equal((await GET(request('/api/claims','owner',undefined,{Origin:'https://evil.test'}))).status,403);
 assert.equal((await GET(request('/api/claims','owner',undefined,{cookie:''}))).status,401);
 await query('UPDATE teams SET active=false WHERE id=$1',[team]);assert.equal((await GET(request('/api/claims?id='+reportId,'manager'))).status,404);await query('UPDATE teams SET active=true WHERE id=$1',[team]);
 await query('UPDATE memberships SET active=false WHERE id=$1',[people.owner.id]);assert.equal((await GET(request('/api/claims'))).status,403);await query('UPDATE memberships SET active=true WHERE id=$1',[people.owner.id]);
 const hash=createHash('sha256').update('claim-read:'+people.owner.id).digest('hex');await query("INSERT INTO request_limits(key,count,expires_at) VALUES($1,120,now()+interval '1 minute') ON CONFLICT(key) DO UPDATE SET count=120,expires_at=now()+interval '1 minute'",[hash]);assert.equal((await GET(request('/api/claims'))).status,429);
});

test('uploads validate bytes/type/size and preserve exact PostgreSQL originals and hashes',async()=>{
 const bytes=await readFile(new URL('fixtures/coffee.png',import.meta.url));
 await result(await uploadBytes(reportId,lineId,bytes,'image/jpeg','fake.jpg'),415);
 await result(await uploadBytes(reportId,lineId,Buffer.from('not a receipt'),'image/png','bad.png'),415);
 await result(await uploadBytes(reportId,lineId,bytes,'image/webp','bad.webp'),415);
 await result(await uploadBytes(reportId,lineId,bytes,'image/png','coffee.png','owner',{'content-length':'10000001'}),413);
 await result(await uploadBytes(reportId,lineId,Buffer.alloc(10000001),'image/png','large.png'),413);
 await result(await uploadBytes(reportId,lineId,Buffer.alloc(0),'image/png','empty.png'),413);
 const huge=await sharp({create:{width:5000,height:5000,channels:3,background:'white'}}).png().toBuffer();await result(await uploadBytes(reportId,lineId,huge,'image/png','huge.png'),415);
 const interactive=await PDFDocument.create();interactive.addPage();interactive.catalog.set(PDFName.of('OpenAction'),PDFString.of('bad'));await result(await uploadBytes(reportId,lineId,Buffer.from(await interactive.save()),'application/pdf','active.pdf'),415);
 const stored=await result(await uploadBytes(reportId,lineId,bytes,'image/png','coffee.png'),201);
 const row=(await query('SELECT * FROM receipts WHERE id=$1',[stored.id])).rows[0];assert.deepEqual(row.original,bytes);assert.equal(row.sha256,createHash('sha256').update(bytes).digest('hex'));assert.equal(row.size,bytes.length);
 const context={params:Promise.resolve({id:stored.id})};
 await ask();
 for(const who of ['owner','manager','finance','admin']){const response=await download(request('/api/receipts/'+stored.id,who),context);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.match(response.headers.get('content-disposition')||'',/attachment/);}
 for(const who of ['peer','unassigned','foreign'])assert.ok([403,404].includes((await download(request('/api/receipts/'+stored.id,who),context)).status));
 assert.equal((await download(request('/api/receipts/'+stored.id,'owner',undefined,{Origin:'https://evil.test'}),context)).status,403);
 await result(await uploadBytes(reportId,lineId,bytes,'image/png','stolen.png','peer'),404);
 const v=await view();assert.equal(v.receipts[0].status,'queued');assert.equal(v.receipts[0].result,null);
});

test('duplicates remain intact, threshold equality blocks missing receipts, reviewer reasons bind current evidence',async()=>{
 const activeReceiptCount=async ()=>(await query<{n:number}>('SELECT count(*)::int n FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.company_id=$1 AND l.removed_at IS NULL',[company])).rows[0].n;
 const originalReceiptCount=await activeReceiptCount();
 const id=await create();let v=await add(id,{merchant:'North Star Coffee',amount:'18.40'});const duplicate=v.lines[0].id;
 assert.ok(v.exceptions.some((e:{type:string})=>e.type==='possible_duplicate'));assert.ok(v.exceptions.some((e:{type:string})=>e.type==='missing_receipt'));
 const image=await readFile(new URL('fixtures/coffee.png',import.meta.url));const legitimate=await sharp(image).jpeg().toBuffer();await result(await uploadBytes(id,duplicate,legitimate,'image/jpeg','different.jpg'),201);v=await view(id);assert.ok(v.exceptions.some((e:{type:string})=>e.type==='possible_duplicate'));assert.ok(!v.exceptions.some((e:{severity:string})=>e.severity==='block'));
 await result(await uploadBytes(id,duplicate,image,'image/png','same.png'),201);v=await view(id);const flag=v.exceptions.find((e:{type:string})=>e.type==='identical_receipt');assert.ok(flag);assert.equal(flag.severity,'block');
 const body={action:'override',reportId:id,version:v.report.version,lineId:duplicate,type:flag.type,evidence:flag.evidence,reason:'Admin reviewed the original receipt'};
 await mutate(body,'owner',403);await mutate(body,'admin',404);await ask(id);await mutate(body,'admin');await ask(id);await mutate({...body,reason:'   '},'manager',400);const managerReason='Manager confirmed this is a separate allocation';await mutate({...body,reason:managerReason},'manager');v=await view(id);const managerDecision=v.exceptions.find((e:{type:string})=>e.type==='identical_receipt').decision;assert.equal(managerDecision.reason,managerReason);assert.equal((await query('SELECT actor_id FROM expense_exception_decisions WHERE company_id=$1 AND line_id=$2 AND type=$3 ORDER BY created_at DESC LIMIT 1',[company,duplicate,flag.type])).rows[0].actor_id,people.manager.id);
 assert.equal((await view(id)).receipts.length,2);assert.equal(await activeReceiptCount(),originalReceiptCount+2);
 await add(id,{lineId:duplicate,merchant:'North Star Coffee',amount:'18.40',notes:'Changed evidence'});await ask(id);await mutate({...body,version:(await view(id)).report.version},'manager',409);
 const threshold=await create();let thresholdView=await add(threshold,{amount:'10.00'});assert.ok(thresholdView.exceptions.some((e:{type:string})=>e.type==='missing_receipt'));
 thresholdView=await add(threshold,{lineId:thresholdView.lines[0].id,amount:'50.01'});assert.ok(thresholdView.exceptions.some((e:{type:string})=>e.type==='category_threshold'));
 const incomplete=await create();const missing=await add(incomplete,{merchant:'',categoryId:'',purpose:'',amount:'',currency:'USD',rate:'',rateDate:''});assert.equal(missing.totalIncomplete,true);assert.ok(missing.exceptions.some((e:{type:string;overridable:boolean})=>e.type==='missing_fields'&&!e.overridable)); const removedReport=await create(),removed=await add(removedReport,{merchant:'Removed receipt fixture',expenseDate:'2026-11-23',amount:'19.00'}),removedLine=removed.lines[0].id,removedBytes=Buffer.from(await sharp(image).resize(333).png().toBuffer());await result(await uploadBytes(removedReport,removedLine,removedBytes,'image/png','removed.png'),201);let afterUpload=await view(removedReport);await mutate({action:'remove_line',reportId:removedReport,version:afterUpload.report.version,lineId:removedLine});await add(removedReport,{merchant:'Removed receipt fixture',expenseDate:'2026-11-23',amount:'19.00'});afterUpload=await view(removedReport);await result(await uploadBytes(removedReport,afterUpload.lines[0].id,removedBytes,'image/png','replacement.png'),201);afterUpload=await view(removedReport);assert.ok(!afterUpload.exceptions.some((e:{type:string})=>['identical_receipt','possible_duplicate'].includes(e.type)));

});

test('expense CSV preview ignores a removed line when checking possible duplicates',async()=>{
 const id=await create(),initial=await add(id,{merchant:'Removed CSV fixture',expenseDate:'2026-11-23',purpose:'Train',amount:'19.00'});
 const csv=['report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes',`${id},Removed CSV fixture,2026-11-23,${category},Train,19.00,EUR,,,false,,CSV preview`].join('\n');
 const preview=()=>importPOST(request('/api/import','owner',{action:'preview',type:'expenses',csv},{'Idempotency-Key':randomUUID()}));let rows=await result(await preview());assert.equal(rows.errorCount,0);assert.ok(rows.rows[0].duplicates.length>0);await mutate({action:'remove_line',reportId:id,version:initial.report.version,lineId:initial.lines[0].id});rows=await result(await preview());assert.equal(rows.errorCount,0);assert.deepEqual(rows.rows[0].duplicates,[]);
});

test('expense CSV import enforces the note limit in preview and apply',async()=>{
 const id=await create();
 const notes='Synthetic client travel note'.padEnd(4000,'.');
 const csv=(value:string)=>[
  'report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes',
  `${id},Boundary Rail,2026-11-23,${category},Client travel,4.61,EUR,,,false,,${value}`,
 ].join('\n');
 const importNotes=(action:'preview'|'apply',value:string)=>importPOST(request('/api/import','owner',
  {action,type:'expenses',csv:csv(value)},{'Idempotency-Key':randomUUID()}));

 const oversized=notes+'.';
 const rejected=await result(await importNotes('preview',oversized));
 assert.equal(rejected.errorCount,1);
 assert.match(rejected.rows[0].errors.join(' '),/Notes.*maximum 4000 characters/);
 await result(await importNotes('apply',oversized),409);
 assert.equal((await query('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2',[company,id])).rowCount,0);

 const accepted=await result(await importNotes('preview',notes));
 assert.equal(accepted.errorCount,0);
 const applied=await result(await importNotes('apply',notes));
 assert.equal(applied.appliedCount,1);
 const draft=await view(id);
 const submitted=await mutate({action:'submit',reportId:id,version:draft.report.version});
 const review=await view(id,'manager');
 assert.equal(review.lines[0].notes,notes);
 const revision=await query<{snapshot:{lines:{notes:string}[]}}>(
  'SELECT snapshot FROM report_revisions WHERE company_id=$1 AND report_id=$2 AND revision=$3',
  [company,id,submitted.revision]);
 assert.equal(revision.rows[0].snapshot.lines[0].notes,notes);
});

test('real local OCR extracts expected fields from PNG, JPEG, scanned PDF and text PDF; late jobs never replace edits', {timeout:240000},async()=>{
 // Prior duplicate tests queued other receipts; isolate the worker fixture batch.
 await query("UPDATE receipt_jobs SET status='failed',attempts=3 WHERE company_id=$1",[company]);
 const fixtures=JSON.parse(await readFile(new URL('fixtures/receipts.json',import.meta.url),'utf8')) as {file:string;merchant:string;date:string;amount:string;currency:string}[];
 for(const fixture of fixtures){
  const id=await create(),v=await add(id,{merchant:'User corrected merchant',amount:'99.99'}),line=v.lines[0].id;
  const bytes=await readFile(new URL('fixtures/'+fixture.file,import.meta.url));const mime=fixture.file.endsWith('.png')?'image/png':fixture.file.endsWith('.jpg')?'image/jpeg':'application/pdf';
  const stored=await result(await uploadBytes(id,line,bytes,mime,fixture.file,'owner',{'x-claim-locale':fixture.currency==='USD'?'en-US':'en-GB'}),201);
  assert.equal((await runOcrJobs(1)).ocr,1);const job=(await query('SELECT * FROM receipt_jobs WHERE receipt_id=$1',[stored.id])).rows[0];assert.ok(job.result,JSON.stringify(job));
  const extraction=job.result as Record<string,Candidate>;assert.equal(extraction.merchant.value,fixture.merchant);assert.equal(extraction.amount.value,fixture.amount);assert.equal(extraction.currency.value,fixture.currency);assert.equal(extraction.date.value,fixture.currency==='USD'?'2026-11-22':fixture.file==='coffee.png'?'2026-11-23':fixture.file==='hotel-scan.pdf'?'2026-11-21':'2026-11-20');
  for(const field of ['merchant','date','amount','currency']){assert.ok(extraction[field].confidence>=50,JSON.stringify(extraction));assert.ok(['ok','uncertain'].includes(extraction[field].state));}
  const after=await view(id);assert.equal(after.lines[0].merchant,'User corrected merchant');assert.equal(after.lines[0].original_minor,'9999');assert.equal(after.lines[0].company_minor,'9999');
  console.log('Recognized fixture',fixture.file,JSON.stringify(Object.fromEntries(['merchant','date','amount','currency'].map(k=>[k,extraction[k]]))));
 }
});

test('OCR uses the company currency when a text PDF has an ambiguous dollar symbol',async()=>{
 await query("UPDATE receipt_jobs SET status='failed',attempts=3 WHERE company_id=$1 AND status='queued'",[second]);await query("UPDATE companies SET currency='CAD' WHERE id=$1",[second]);const cadCategory=randomUUID();await query('INSERT INTO categories(id,company_id,name,threshold_minor) VALUES($1,$2,$3,$4)',[cadCategory,second,'CAD travel',10000]);
 const id=await create('foreign'),v=await view(id,'foreign');await mutate({action:'line',reportId:id,version:v.report.version,merchant:'Synthetic Shop',expenseDate:'2026-11-23',categoryId:cadCategory,purpose:'Text PDF currency test',amount:'1.00',currency:'CAD'},'foreign');const line=(await view(id,'foreign')).lines[0];
 const doc=await PDFDocument.create(),page=doc.addPage();page.drawText('SYNTHETIC SHOP',{x:40,y:740});page.drawText('TOTAL $42.00',{x:40,y:710});const bytes=Buffer.from(await doc.save()),receipt=await result(await uploadBytes(id,line.id,bytes,'application/pdf','cad-total.pdf','foreign'),201);
 assert.equal((await runOcrJobs(1)).ocr,1);const job=(await query<{result:{currency:{value:string|null;state:string}}}>('SELECT result FROM receipt_jobs WHERE receipt_id=$1',[receipt.id])).rows[0].result;const currencyContext=(await query('SELECT co.currency,l.company_currency FROM receipts r JOIN companies co ON co.id=r.company_id JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.id=$1',[receipt.id])).rows[0];assert.equal(job.currency.value,'CAD',JSON.stringify(currencyContext));assert.equal(job.currency.state,'uncertain');
});

test('applying OCR currency succeeds when the expense amount is still missing',async()=>{
 const makeReceipt=async(id:string,lineId:string,name:string,resultValue:Record<string,unknown>,bytes?:Buffer)=>{const receiptBytes=bytes??await readFile(new URL('fixtures/coffee.png',import.meta.url)),receipt=await result(await uploadBytes(id,lineId,receiptBytes,'image/png',name),201);await query('UPDATE receipt_jobs SET result=$1::jsonb,status=\'ok\' WHERE receipt_id=$2',[JSON.stringify(resultValue),receipt.id]);return receipt;};
 const id=await create(),draft=await add(id,{amount:'',currency:'EUR'}),line=draft.lines[0],currencyReceipt=await makeReceipt(id,line.id,'currency-only.png',{currency:{value:'USD',confidence:82,state:'ok'}});
 await mutate({action:'apply_ocr',reportId:id,version:(await view(id)).report.version,lineId:line.id,receiptId:currencyReceipt.id,fields:['currency']});
 let saved=(await query('SELECT original_amount,original_minor,original_currency,original_exponent,company_minor,rate,rate_scaled,rate_date FROM expense_lines WHERE id=$1',[line.id])).rows[0];
 assert.equal(saved.original_amount,null);assert.equal(saved.original_minor,null);assert.equal(saved.original_currency,'USD');assert.equal(saved.original_exponent,2);assert.equal(saved.company_minor,null);assert.equal(saved.rate,null);assert.equal(saved.rate_scaled,null);assert.equal(saved.rate_date,null);
 const amountReceipt=await makeReceipt(id,line.id,'amount-after-currency.png',{amount:{value:'1.25',confidence:92,state:'ok'}});await mutate({action:'apply_ocr',reportId:id,version:(await view(id)).report.version,lineId:line.id,receiptId:amountReceipt.id,fields:['amount']});saved=(await query('SELECT original_minor,company_minor,rate,rate_scaled,rate_date FROM expense_lines WHERE id=$1',[line.id])).rows[0];assert.equal(saved.original_minor,'125');assert.equal(saved.company_minor,null);assert.equal(saved.rate,null);assert.equal(saved.rate_scaled,null);assert.equal(saved.rate_date,null);const incomplete=await view(id);assert.ok(incomplete.exceptions.some((e:{type:string;message:string})=>e.type==='missing_fields'&&e.message.includes('exchange rate and rate date')));await mutate({action:'submit',reportId:id,version:incomplete.report.version},'owner',409);
 await mutate({action:'line',reportId:id,version:(await view(id)).report.version,lineId:line.id,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'Client meeting',amount:'1.25',currency:'USD',rate:'0.92',rateDate:'2026-11-23'});saved=(await query('SELECT company_minor,rate,rate_scaled,rate_date FROM expense_lines WHERE id=$1',[line.id])).rows[0];assert.equal(saved.company_minor,'115');assert.equal(saved.rate,'0.92');assert.equal(saved.rate_scaled,'920000000000');assert.equal(String(saved.rate_date).slice(0,10),'2026-11-23');
 const oneCall=await create(),oneLine=(await add(oneCall,{amount:'',currency:'EUR'})).lines[0],bothReceipt=await makeReceipt(oneCall,oneLine.id,'currency-and-amount.png',{currency:{value:'USD',confidence:90,state:'ok'},amount:{value:'1.25',confidence:94,state:'ok'}});await mutate({action:'apply_ocr',reportId:oneCall,version:(await view(oneCall)).report.version,lineId:oneLine.id,receiptId:bothReceipt.id,fields:['currency','amount']});saved=(await query('SELECT original_minor,original_currency,company_minor,rate,rate_scaled,rate_date FROM expense_lines WHERE id=$1',[oneLine.id])).rows[0];assert.equal(saved.original_minor,'125');assert.equal(saved.original_currency,'USD');assert.equal(saved.company_minor,null);assert.equal(saved.rate,null);assert.equal(saved.rate_scaled,null);assert.equal(saved.rate_date,null);
 for(const [currency,amount,rate,expected] of [['JPY','125','0.0065','81'],['KWD','1.234','2','247']] as const){const precisionReport=await create(),precisionLine=(await add(precisionReport,{amount:'',currency:'EUR'})).lines[0],receipt=await makeReceipt(precisionReport,precisionLine.id,`${currency}.png`,{currency:{value:currency,confidence:90,state:'ok'},amount:{value:amount,confidence:94,state:'ok'}});await mutate({action:'apply_ocr',reportId:precisionReport,version:(await view(precisionReport)).report.version,lineId:precisionLine.id,receiptId:receipt.id,fields:['currency','amount']});saved=(await query('SELECT original_minor,original_exponent,company_minor,rate FROM expense_lines WHERE id=$1',[precisionLine.id])).rows[0];assert.equal(saved.company_minor,null);assert.equal(saved.rate,null);assert.equal(saved.original_exponent,currency==='JPY'?0:3);await mutate({action:'line',reportId:precisionReport,version:(await view(precisionReport)).report.version,lineId:precisionLine.id,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'Client meeting',amount,currency,rate,rateDate:'2026-11-23'});assert.equal((await query('SELECT company_minor FROM expense_lines WHERE id=$1',[precisionLine.id])).rows[0].company_minor,expected);}
 const back=await create(),backLine=(await add(back,{amount:'',currency:'EUR'})).lines[0],backReceipt=await makeReceipt(back,backLine.id,'back-eur.png',{currency:{value:'USD',confidence:90,state:'ok'}});await mutate({action:'apply_ocr',reportId:back,version:(await view(back)).report.version,lineId:backLine.id,receiptId:backReceipt.id,fields:['currency']});await mutate({action:'line',reportId:back,version:(await view(back)).report.version,lineId:backLine.id,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'Client meeting',amount:'1.25',currency:'EUR',rate:'',rateDate:''});saved=(await query('SELECT original_currency,original_minor,company_minor,rate,rate_scaled,rate_date FROM expense_lines WHERE id=$1',[backLine.id])).rows[0];assert.equal(saved.original_currency,'EUR');assert.equal(saved.original_minor,'125');assert.equal(saved.company_minor,'125');assert.equal(saved.rate,'1');assert.equal(saved.rate_scaled,'1000000000000');assert.equal(saved.rate_date,null);
 const manual=await create(),manualLine=(await add(manual,{amount:'',currency:'EUR'})).lines[0],manualFields={reportId:manual,version:(await view(manual)).report.version,lineId:manualLine.id,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'Client meeting',amount:'1.25',currency:'USD',rateDate:'2026-11-23'};await mutate({action:'line',...manualFields,rate:'1'},'owner',400);await mutate({action:'line',...manualFields,rate:'1',rateConfirmed:true});assert.equal((await query('SELECT company_minor FROM expense_lines WHERE id=$1',[manualLine.id])).rows[0].company_minor,'125');
 const frozen=await create(),frozenLine=(await add(frozen,{amount:'1.25',currency:'EUR'})).lines[0],uniqueReceipt=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize({width:337}).png().toBuffer(),frozenReceipt=await makeReceipt(frozen,frozenLine.id,'frozen-currency.png',{currency:{value:'USD',confidence:90,state:'ok'}},uniqueReceipt),beforeSubmit=await view(frozen);assert.deepEqual(beforeSubmit.exceptions.filter((e:{severity:string;decision?:unknown})=>e.severity==='block'&&!e.decision).map((e:{type:string})=>e.type),[]);await mutate({action:'submit',reportId:frozen,version:beforeSubmit.report.version});const snapshot=(await query<{snapshot:unknown;sha256:string}>('SELECT snapshot,sha256 FROM report_revisions WHERE report_id=$1 AND revision=1',[frozen])).rows[0];await mutate({action:'apply_ocr',reportId:frozen,version:(await view(frozen)).report.version,lineId:frozenLine.id,receiptId:frozenReceipt.id,fields:['currency']},'owner',403);const unchanged=(await query<{snapshot:unknown;sha256:string}>('SELECT snapshot,sha256 FROM report_revisions WHERE report_id=$1 AND revision=1',[frozen])).rows[0];assert.deepEqual(unchanged.snapshot,snapshot.snapshot);assert.equal(unchanged.sha256,snapshot.sha256);
});

test('failed/uncertain extraction stays editable, scoped retries are bounded and stale leases recover',async()=>{
 const v=await view(),receipt=v.receipts[0],context={params:Promise.resolve({id:receipt.id})};
 await query("UPDATE receipt_jobs SET status='failed',attempts=1 WHERE receipt_id=$1",[receipt.id]);
 assert.equal((await retry(request('/api/receipts/'+receipt.id+'/ocr','peer',{}),context)).status,404);
 assert.equal((await retry(request('/api/receipts/'+receipt.id+'/ocr','owner',{}, {Origin:'https://evil.test'}),context)).status,403);
 await result(await retry(request('/api/receipts/'+receipt.id+'/ocr','owner',{}),context));
 await query("UPDATE receipt_jobs SET status='running',attempts=3,next_at=now()-interval '1 minute',lease_token=$2 WHERE receipt_id=$1",[receipt.id,randomUUID()]);await runOcrJobs(0);assert.equal((await query('SELECT status FROM receipt_jobs WHERE receipt_id=$1',[receipt.id])).rows[0].status,'failed');
 assert.equal((await retry(request('/api/receipts/'+receipt.id+'/ocr','owner',{}),context)).status,409);
 await add(reportId,{lineId,merchant:'Manual entry after failed extraction',amount:'22.00'});assert.equal((await view()).lines[0].merchant,'Manual entry after failed extraction');
 const uncertain=extractReceipt([{text:'Corner Shop',words:[{text:'Corner',confidence:60},{text:'Shop',confidence:60}]}]);assert.equal(uncertain.merchant.state,'uncertain');assert.equal(uncertain.amount.state,'failed');
 const empty=extractReceipt([]);assert.ok(['merchant','date','amount','currency'].every(field=>empty[field as keyof typeof empty]&&typeof empty[field as keyof typeof empty]==='object'));
});

test('an immediate OCR retry waits without spending an attempt when scheduled workers fill both slots',{timeout:20000},async context=>{
 const id=await create(),line=(await add(id)).lines[0].id;
 const image=await readFile(new URL('fixtures/coffee.png',import.meta.url));
 const receiptIds:string[]=[];
 for(const width of [341,342,343]){
  const bytes=await sharp(image).resize(width).png().toBuffer();
  const receipt=await result(await uploadBytes(id,line,bytes,'image/png',`ocr-slot-${width}.png`),201);
  receiptIds.push(receipt.id);
 }
 const retryId=receiptIds[2];
 // Put the synthetic jobs ahead of any other scheduled fixtures.
 await query("UPDATE receipt_jobs SET created_at='2000-01-01' WHERE receipt_id=ANY($1::uuid[])",[receiptIds]);
 await query("UPDATE receipt_jobs SET status='failed',attempts=1 WHERE receipt_id=$1",[retryId]);
 const job=async(receiptId:string)=>(await query(
  'SELECT status,attempts,lease_token,next_at<=now() AS ready FROM receipt_jobs WHERE receipt_id=$1',[receiptId],
 )).rows[0];

 const candidate={state:'ok',value:'synthetic',confidence:100};
 const extraction={merchant:candidate,date:candidate,amount:candidate,currency:candidate};
 const workers:ChildProcess[]=[];
 const realSpawn=childProcess.spawn;
 const spawn=context.mock.method(childProcess,'spawn',(file:string,args?:readonly string[],options?:unknown)=>{
  if(file!==process.execPath||!args?.some(arg=>arg==='server/ocr-task.ts'||arg==='scripts/ocr-task.mjs')){
   return Reflect.apply(realSpawn,childProcess,[file,args,options]);
  }
  const worker=realSpawn(process.execPath,['-e',`
   process.stdin.resume();
   process.once('message', result => {
    process.stdout.write(JSON.stringify(result));
    process.disconnect();
   });
  `],{stdio:['pipe','pipe','pipe','ipc']});
  workers.push(worker);
  if(workers.length>2)worker.send(extraction);
  return worker;
 });
 syncBuiltinESMExports();
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 let releasedClaims=0;
 // Close the backend at the end of each claim transaction to exercise
 // worker admission and release without affinity to that session.
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length)return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const release=client.release.bind(client);
   client.release=()=>{
    releasedClaims++;
    release(true);
   };
   return client;
  });
 });
 const first=runOcrJobs(1);
 const second=runOcrJobs(1);
 const settled=Promise.allSettled([first,second]);
 try{
  for(let attempt=0;workers.length<2&&attempt<500;attempt++)await delay(10);
  assert.equal(workers.length,2);
  assert.equal(releasedClaims,2);
  const leased=await query('SELECT lease_token FROM ocr_worker_slots ORDER BY id');
  assert.equal(leased.rowCount,2);
  const tokens=new Set(leased.rows.map(row=>row.lease_token));
  for(const receiptId of receiptIds.slice(0,2)){
   const state=await job(receiptId);
   assert.equal(state.status,'running');
   assert.equal(state.attempts,1);
   assert.ok(state.lease_token&&tokens.delete(state.lease_token));
  }

  const path=`/api/receipts/${retryId}/ocr?run=now`;
  assert.deepEqual(await result(await retry(request(path,'owner',{}),{params:Promise.resolve({id:retryId})})),
   {queued:true,processed:false});
  assert.equal(workers.length,2);
  assert.deepEqual(await job(retryId),{status:'queued',attempts:1,lease_token:null,ready:true});
  assert.deepEqual(await runOcrJobs(1),{ocr:0});
  assert.equal(workers.length,2);

  workers[0].send(extraction);
  // The job whose worker closed releases its slot before its runner returns.
  assert.deepEqual(await Promise.race([first,second]),{ocr:1});
  assert.deepEqual(await runOcrJobs(1),{ocr:1});
  assert.equal(workers.length,3);
  const completed=await job(retryId);
  assert.equal(completed.status,'ok');
  assert.equal(completed.attempts,2);
  assert.equal(completed.lease_token,null);
  workers[1].send(extraction);
  assert.deepEqual(await Promise.all([first,second]),[{ocr:1},{ocr:1}]);
  assert.equal((await query('SELECT id FROM ocr_worker_slots WHERE lease_token IS NOT NULL')).rowCount,0);
 }finally{
  for(const worker of workers)if(worker.exitCode===null&&worker.signalCode===null)worker.kill('SIGKILL');
  await settled;
  connect.mock.restore();
  spawn.mock.restore();
  syncBuiltinESMExports();
 }
});

test('report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles',async()=>{
 const id=await create();await add(id,{merchant:'=HYPERLINK("https://example.test","receipt")',amount:'5.00'});let v=await view(id);const receiptOne=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(321).png().toBuffer(),receiptTwo=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(322).png().toBuffer();await result(await uploadBytes(id,v.lines[0].id,receiptOne,'image/png','First long receipt filename '+('A'.repeat(100)+'.png'),'owner'),201);await result(await uploadBytes(id,v.lines[0].id,receiptTwo,'image/png','Second long receipt filename '+('B'.repeat(100)+'.png'),'owner'),201);v=await view(id);
 const submitted=await mutate({action:'submit',reportId:id,version:v.report.version},'owner');assert.equal(submitted.state,'submitted');assert.equal(submitted.revision,1);
 const frozen=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=1',[id])).rows[0],frozenSnapshot=frozen.snapshot as {lines:{company_minor:string}[]};assert.equal(frozenSnapshot.lines[0].company_minor,'500');assert.equal(frozen.sha256,createHash('sha256').update(stableJson(frozenSnapshot)).digest('hex'));
 v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:0,stage:'manager',decision:'approved'},'manager',409);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);const payload={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'approved'};
 const raced=await Promise.all([POST(request('/api/claims','manager',payload)),POST(request('/api/claims','manager',payload))]);assert.deepEqual(raced.map(x=>x.status).sort(),[200,409]);
 v=await view(id);assert.equal(v.report.state,'finance_review');const financeDecision={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'finance',decision:'approved'};await mutate(financeDecision,'finance');
 assert.equal((await view(id)).report.state,'approved');assert.equal((await mutate({...financeDecision,version:(await view(id)).report.version},'finance',409)).error,'Report is not waiting at this approval stage.');

 async function exportState(){
  const reports=await query('SELECT * FROM expense_reports WHERE company_id=$1 ORDER BY id',[company]);
  const batches=await query('SELECT * FROM export_batches WHERE company_id=$1 ORDER BY id',[company]);
  const audit=await query("SELECT * FROM foundation_audit WHERE company_id=$1 AND action='finance.export.created' ORDER BY id",[company]);
  return {reports:reports.rows,batches:batches.rows,audit:audit.rows};
 }
 const beforeExport=await exportState();
 const memberId=people.financePeer.id;
 const revocations=[
  ['company',false,'finance'],['company',true,'employee'],
  ['membership',false,'finance'],['membership',true,'employee'],
 ] as const;
 for(const [lock,active,role] of revocations){
  let pending:Promise<Response>|undefined;
  try{
   await transaction(async client=>{
    if(lock==='company')await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[company]);
    const {pid}=(await client.query('SELECT pg_backend_pid() AS pid')).rows[0];
    await client.query('UPDATE memberships SET active=$1,role=$2 WHERE id=$3',[active,role,memberId]);
    pending=exportPOST(request('/api/export','financePeer',{}));
    const deadline=Date.now()+5000;
    do{
     const {rows}=await query<{waiting:boolean}>('SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting',[pid]);
     if(rows[0].waiting)return;
     await delay(20);
    }while(Date.now()<deadline);
    assert.fail(`Finance export did not wait for the ${lock} lock`);
   });
   assert.ok(pending);
   await result(await pending,403);
   assert.deepEqual(await exportState(),beforeExport);
  }finally{
   await pending;
   await query("UPDATE memberships SET active=true,role='finance' WHERE id=$1",[memberId]);
  }
 }

 const exportRace=await Promise.all([exportPOST(request('/api/export','finance',{})),exportPOST(request('/api/export','finance',{}))]);assert.deepEqual(exportRace.map(r=>r.status).sort(),[200,409]);const created=await result(exportRace.find(r=>r.status===200)!);assert.equal(created.reportCount,1);assert.equal(created.lineCount,1);assert.equal(created.totalMinor,'500');
 assert.deepEqual((await view(id,'finance')).financeExports,[{id:created.id,version:created.version}]);
 assert.deepEqual((await view(id,'owner')).financeExports,[]);
 const batch=(await query('SELECT * FROM export_batches WHERE id=$1',[created.id])).rows[0],csvBytes=Buffer.from(batch.csv_bytes as Buffer),pdfBytes=Buffer.from(batch.pdf_bytes as Buffer);assert.equal(batch.csv_sha256,createHash('sha256').update(csvBytes).digest('hex'));assert.equal(batch.pdf_sha256,createHash('sha256').update(pdfBytes).digest('hex'));assert.equal(csvBytes.subarray(0,3).toString('hex'),'efbbbf');
 const csvText=csvBytes.toString('utf8');assert.ok(csvText.includes("'=HYPERLINK("), 'CSV formula merchant must be escaped');assert.match(csvText,/TOTAL/);assert.match(csvText,/"500","5\.00","EUR"/);const companyAmounts=[...csvText.matchAll(/"(\d+)","(\d+\.\d{2})","EUR"/g)];assert.equal(companyAmounts.slice(0,-1).reduce((sum,m)=>sum+BigInt(m[1]),0n),BigInt(companyAmounts.at(-1)![1]));assert.equal(companyAmounts.at(-1)![2],decimalAmount(companyAmounts.at(-1)![1],'EUR'));const pdfTask=getDocument({data:new Uint8Array(pdfBytes)}),pdfDoc=await pdfTask.promise;let packetText='';for(let page=1;page<=pdfDoc.numPages;page++)packetText+=(await (await pdfDoc.getPage(page)).getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ');assert.match(packetText,/TOTAL 5\.00 EUR/);assert.match(packetText,/First long receipt filename/);assert.match(packetText,/Second long receipt filename/);for(const receipt of [receiptOne,receiptTwo])assert.ok(packetText.includes(createHash('sha256').update(receipt).digest('hex')));assert.match(packetText,/B manager/);assert.match(packetText,/B finance/);assert.match(csvText,/manager:approved:B manager:\d{4}-\d{2}-\d{2}T/);assert.match(csvText,/finance:approved:B finance:\d{4}-\d{2}-\d{2}T/);await pdfTask.destroy();
 const ctx=request(`/api/export?id=${created.id}&format=csv`,'finance');const downloaded=await exportGET(ctx);assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),csvBytes);assert.match(downloaded.headers.get('x-claim-batch')||'',/re-download/);
 assert.equal((await view(id)).report.state,'exported');assert.equal((await exportPOST(request('/api/export','finance',{}))).status,409);
 await mutate({action:'correct',reportId:id,version:(await view(id)).report.version},'finance');v=await view(id);assert.equal(v.report.state,'draft');assert.equal(v.report.revision,2);const correction=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=2',[id])).rows[0];assert.equal(correction.supersedes_id,frozen.id);assert.equal((await query('SELECT decision FROM report_approvals WHERE report_id=$1 AND revision=1 AND stage=\'finance\'',[id])).rows[0].decision,'revoked');
 await add(id,{lineId:v.lines[0].id,amount:'6.00'});v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:v.report.revision},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'finance',decision:'approved'},'finance');const correctedRevision=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=$2',[id,(await view(id)).report.revision])).rows[0];assert.equal(correctedRevision.supersedes_id,correction.id);const correctedExport=await result(await exportPOST(request('/api/export','finance',{})));assert.equal(correctedExport.totalMinor,'600');const correctedBatch=(await query<{csv_bytes:Buffer;pdf_bytes:Buffer}>('SELECT csv_bytes,pdf_bytes FROM export_batches WHERE id=$1',[correctedExport.id])).rows[0],correctedCsv=Buffer.from(correctedBatch.csv_bytes).toString('utf8'),parsedCorrected=parseCsv(correctedCsv.replace(/^\uFEFF/,'')),correctedPdf=Buffer.from(correctedBatch.pdf_bytes);assert.ok(correctedCsv.includes(String(correction.id)));assert.equal(parsedCorrected.find(row=>row[0]===id)?.[parsedCorrected[0].indexOf('previous_export_revision_id')],frozen.id);assert.match(correctedCsv,/previous_export_batch/);const correctedTask=getDocument({data:new Uint8Array(correctedPdf)}),correctedDoc=await correctedTask.promise;let correctedText='';for(let page=1;page<=correctedDoc.numPages;page++)correctedText+=(await (await correctedDoc.getPage(page)).getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ');assert.match(correctedText,/CORRECTION of exported revision 1; supersedes revision 2; previously exported in batch .* v1; not an additional claim/);await correctedTask.destroy();
 v=await view(id);await mutate({action:'correct',reportId:id,version:v.report.version},'finance');v=await view(id);await add(id,{lineId:v.lines[0].id,amount:'7.00'});v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:v.report.revision},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'finance',decision:'approved'},'finance');const third=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=4',[id])).rows[0];assert.equal(third.supersedes_id,correctedRevision.id);const thirdExport=await result(await exportPOST(request('/api/export','finance',{})));const thirdCsv=Buffer.from((await query<{csv_bytes:Buffer}>('SELECT csv_bytes FROM export_batches WHERE id=$1',[thirdExport.id])).rows[0].csv_bytes).toString('utf8');assert.ok(thirdCsv.includes(`${correctedExport.id} v2`));
 const latest=(await exportGET(request(`/api/export?id=${created.id}&format=csv`,'finance')));assert.deepEqual(Buffer.from(await latest.arrayBuffer()),csvBytes);
});

test('changes-requested resubmission is not a correction, and later corrections name the last exported batch',async()=>{
 const id=await create();await add(id,{amount:'4.00'});let v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');const revision1=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=1',[id])).rows[0];v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'changes_requested',reason:'Add a clearer purpose.'},'manager');v=await view(id);await mutate({action:'revise',reportId:id,version:v.report.version},'owner');v=await add(id,{lineId:v.lines[0].id,amount:'5.00'});await mutate({action:'submit',reportId:id,version:v.report.version},'owner');const revision2=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=2',[id])).rows[0];assert.equal(revision2.supersedes_id,revision1.id);v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:2},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:2,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:2,stage:'finance',decision:'approved'},'finance');const firstExport=await result(await exportPOST(request('/api/export','finance',{})));const firstRow=(await query<{csv_bytes:Buffer;pdf_bytes:Buffer}>('SELECT csv_bytes,pdf_bytes FROM export_batches WHERE id=$1',[firstExport.id])).rows[0],firstCsv=Buffer.from(firstRow.csv_bytes).toString('utf8'),parsedFirst=parseCsv(firstCsv.replace(/^\uFEFF/,'')),previousIndex=parsedFirst[0].indexOf('previous_export_batch');assert.equal(parsedFirst.find(row=>row[0]===id)?.[previousIndex],'');assert.equal(parsedFirst[0][parsedFirst[0].indexOf('previous_export_revision_id')],'previous_export_revision_id');assert.doesNotMatch(firstCsv,/CORRECTION|unknown/);const firstTask=getDocument({data:new Uint8Array(firstRow.pdf_bytes)}),firstDoc=await firstTask.promise;let firstText='';for(let page=1;page<=firstDoc.numPages;page++)firstText+=(await (await firstDoc.getPage(page)).getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ');assert.match(firstText,/Resubmitted after changes; revision 1 was never exported/);assert.doesNotMatch(firstText,/CORRECTION|unknown/);await firstTask.destroy();
 v=await view(id);await mutate({action:'correct',reportId:id,version:v.report.version},'finance');const revision3=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=3',[id])).rows[0];assert.equal(revision3.supersedes_id,revision2.id);v=await add(id,{lineId:(await view(id)).lines[0].id,amount:'6.00'});await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);assert.equal(v.report.revision,4);const revision4=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=4',[id])).rows[0];assert.equal(revision4.supersedes_id,revision3.id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:4},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:4,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:4,stage:'finance',decision:'approved'},'finance');const secondExport=await result(await exportPOST(request('/api/export','finance',{})));const secondRow=(await query<{csv_bytes:Buffer;pdf_bytes:Buffer}>('SELECT csv_bytes,pdf_bytes FROM export_batches WHERE id=$1',[secondExport.id])).rows[0],secondCsv=Buffer.from(secondRow.csv_bytes).toString('utf8'),parsedSecond=parseCsv(secondCsv.replace(/^\uFEFF/,'')),previousRevisionIndex=parsedSecond[0].indexOf('previous_export_revision_id');assert.ok(secondCsv.includes(`${firstExport.id} v${firstExport.version}`));assert.equal(parsedSecond.find(row=>row[0]===id)?.[previousRevisionIndex],revision2.id);
 v=await view(id);await mutate({action:'correct',reportId:id,version:v.report.version},'finance');const revision5=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=5',[id])).rows[0];assert.equal(revision5.supersedes_id,revision4.id);v=await add(id,{lineId:(await view(id)).lines[0].id,amount:'7.00'});await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);assert.equal(v.report.revision,6);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:6},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:6,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:6,stage:'finance',decision:'approved'},'finance');const thirdExport=await result(await exportPOST(request('/api/export','finance',{})));const thirdCsv=Buffer.from((await query<{csv_bytes:Buffer}>('SELECT csv_bytes FROM export_batches WHERE id=$1',[thirdExport.id])).rows[0].csv_bytes).toString('utf8');assert.ok(thirdCsv.includes(`${secondExport.id} v${secondExport.version}`));
});

test('approval decisions queue private, company-attributed emails once per transition',async()=>{
 const id=await create();await add(id,{amount:'4.00'});let v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');
 const managerApproval=(await query("SELECT id FROM report_approvals WHERE company_id=$1 AND report_id=$2 AND revision=1 AND stage='manager'",[company,id])).rows[0];
 const approvalJobs=await query<{company_id:string;event_key:string;payload:string}>('SELECT company_id,event_key,payload FROM delivery_jobs WHERE event_key=$1',[`approval:${managerApproval.id}`]);assert.equal(approvalJobs.rowCount,1);assert.equal(approvalJobs.rows[0].company_id,company);const approvalMessage=unseal(approvalJobs.rows[0].payload);assert.equal(approvalMessage.to,'batch-b-manager@example.test');assert.ok(approvalMessage.text.includes(`${origin}/claims?id=${id}`));assert.doesNotMatch(approvalMessage.text,/token=/);
 v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'approved'},'manager');
 const managerDecisionJobs=await query<{company_id:string;event_key:string;payload:string}>('SELECT company_id,event_key,payload FROM delivery_jobs WHERE event_key LIKE $1 ORDER BY event_key',[`decision:${id}:1:manager:%`]);assert.equal(managerDecisionJobs.rowCount,2);assert.deepEqual(managerDecisionJobs.rows.map(row=>unseal(row.payload).to).sort(),['batch-b-finance@example.test','batch-b-financepeer@example.test'].sort());assert.ok(managerDecisionJobs.rows.every(row=>row.company_id===company));
 const financeApproval=(await query("SELECT id FROM report_approvals WHERE company_id=$1 AND report_id=$2 AND revision=1 AND stage='finance'",[company,id])).rows[0];assert.equal((await query('SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1 AND event_key=$2',[company,`approval:${financeApproval.id}`])).rows[0].n,0);const reportJobs=await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1',[company]),financeUser=(await query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[people.finance.userId])).rows[0];assert.equal(reportJobs.rows.map(row=>unseal(row.payload)).filter(message=>message.to===financeUser.email&&message.text.includes(`/claims?id=${id}`)).length,1);assert.equal(managerDecisionJobs.rows.filter(row=>unseal(row.payload).to==='batch-b-finance@example.test').length,1);
 v=await view(id);const financeDecision={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'finance',decision:'approved'};await mutate(financeDecision,'finance');const ownerJob=await query<{company_id:string;event_key:string;payload:string}>('SELECT company_id,event_key,payload FROM delivery_jobs WHERE event_key=$1',[`decision:${id}:1:finance`]);assert.equal(ownerJob.rowCount,1);assert.equal(ownerJob.rows[0].company_id,company);const ownerMessage=unseal(ownerJob.rows[0].payload);assert.equal(ownerMessage.to,'batch-b-owner@example.test');assert.ok(ownerMessage.text.includes(`${origin}/claims?id=${id}`));assert.doesNotMatch(ownerMessage.text,/token=/);
 const countBeforeReplay=Number((await query('SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1',[company])).rows[0].n);v=await view(id,'finance');await mutate(financeDecision,'finance',409);assert.equal(Number((await query('SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1',[company])).rows[0].n),countBeforeReplay);
 const changed=await create();await add(changed,{amount:'4.00'});v=await view(changed);await mutate({action:'submit',reportId:changed,version:v.report.version},'owner');v=await view(changed);await mutate({action:'start_review',reportId:changed,version:v.report.version,revision:1},'manager');v=await view(changed);await mutate({action:'decide',reportId:changed,version:v.report.version,revision:1,stage:'manager',decision:'changes_requested',reason:'Please clarify.'},'manager');const changesJob=await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1 AND event_key=$2',[company,`decision:${changed}:1:manager`]);assert.equal(changesJob.rowCount,1);assert.equal(unseal(changesJob.rows[0].payload).to,'batch-b-owner@example.test');
});

test('withdrawal, changes requested and inactive approver reassignment create auditable fresh approval paths',async()=>{
 const id=await create();await add(id,{amount:'4.00'});let v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);
 const oldVersion=v.report.version,decision={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'changes_requested',reason:'Please explain the client meeting.'};await mutate(decision,'manager');assert.equal((await view(id)).report.state,'changes_requested');const ownerComment=await mutate({action:'comment',reportId:id,version:oldVersion,body:'I have added the requested context.'},'owner',201);const commentAudit=await query<{actor_id:string;target:string}>('SELECT actor_id,target FROM foundation_audit WHERE company_id=$1 AND action=$2 ORDER BY created_at DESC LIMIT 1',[company,'report.comment.created']);assert.equal(commentAudit.rows[0].actor_id,people.owner.userId);assert.equal(commentAudit.rows[0].target,id);assert.doesNotMatch(JSON.stringify(commentAudit.rows),/I have added the requested context/);const noticeJobs=(await query("SELECT event_key,payload FROM delivery_jobs WHERE event_key LIKE $1",[`report-comment:${ownerComment.commentId}:%`])).rows;assert.equal(noticeJobs.length,1);assert.ok(String(noticeJobs[0].event_key).includes('batch-b-manager@example.test'));assert.ok(noticeJobs.every(j=>!String(j.event_key).includes('batch-b-peer@example.test')&&!String(j.event_key).includes('batch-b-foreign@example.test')));
 v=await view(id);await mutate({action:'revise',reportId:id,version:v.report.version},'owner');v=await view(id);assert.equal(v.canEdit,true);await mutate({action:'withdraw',reportId:id,version:v.report.version},'owner',409);
 await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);assert.equal(v.report.revision,2);
 const approval=(await query("SELECT id FROM report_approvals WHERE report_id=$1 AND revision=2 AND stage='manager'",[id])).rows[0];await query('UPDATE memberships SET active=false WHERE id=$1',[people.manager.id]);
 await mutate({action:'reassign',reportId:id,version:v.report.version,approvalId:approval.id,approverId:people.admin.id},'finance');const reassignedApproval=(await query("SELECT id FROM report_approvals WHERE company_id=$1 AND report_id=$2 AND revision=2 AND stage='manager' AND decision='pending'",[company,id])).rows[0],reassignJobs=await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1 AND event_key=$2',[company,`approval:${reassignedApproval.id}`]);assert.equal(reassignJobs.rowCount,1);assert.equal(unseal(reassignJobs.rows[0].payload).to,'batch-b-admin@example.test');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:2},'admin');v=await view(id);
 await mutate({action:'decide',reportId:id,version:v.report.version,revision:2,stage:'manager',decision:'approved'},'admin');assert.equal((await view(id)).report.state,'finance_review');
 const audit=(await query("SELECT count(*)::int n FROM foundation_audit WHERE target=$1 AND action='report.approver.reassigned'",[approval.id])).rows[0].n;assert.equal(audit,1);
 const auditLink=String((await query("SELECT detail FROM report_audit_links WHERE report_id=$1 AND action='approver_reassigned'",[id])).rows[0].detail);assert.match(auditLink,/Inactive approver .* reassigned to .* for manager review/);
 await query('UPDATE memberships SET active=true WHERE id=$1',[people.manager.id]);
 const withdrawn=await create();await add(withdrawn,{amount:'3.00'});v=await view(withdrawn);await mutate({action:'submit',reportId:withdrawn,version:v.report.version},'owner');v=await view(withdrawn);await mutate({action:'withdraw',reportId:withdrawn,version:v.report.version},'owner');v=await view(withdrawn);assert.equal(v.report.state,'draft');assert.equal(v.report.revision,2);assert.equal((await query("SELECT decision FROM report_approvals WHERE report_id=$1 AND revision=1 AND stage='manager'",[withdrawn])).rows[0].decision,'revoked');await mutate({action:'submit',reportId:withdrawn,version:v.report.version},'owner');assert.equal((await view(withdrawn)).report.revision,3);assert.equal((await query("SELECT decision FROM report_approvals WHERE report_id=$1 AND revision=3 AND stage='manager'",[withdrawn])).rows[0].decision,'pending');
 const selfOwned=await create('manager');v=await view(selfOwned,'manager');await mutate({action:'line',reportId:selfOwned,version:v.report.version,merchant:'Synthetic cafe',expenseDate:'2026-11-23',categoryId:category,purpose:'Self approval check',amount:'2.00',currency:'EUR'},'manager');v=await view(selfOwned,'manager');await mutate({action:'submit',reportId:selfOwned,version:v.report.version},'manager');v=await view(selfOwned,'manager');await mutate({action:'start_review',reportId:selfOwned,version:v.report.version,revision:1},'manager',403);
});

test('approval notices retire before delivery and retain receipts for submitted requests',async()=>{
 const report=await create();
 const recipient='approval-notice@example.invalid', manager=people.manager;
 const {rows:[account]}=await query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[manager.userId]);
 const notices=()=>query<{id:string;status:string;attempts:number;managed_phase:string|null;receipt_started_at:string|null}>(`
   SELECT j.id,j.status,j.attempts,j.managed_phase,
     j.approval_receipt_started_at::text AS receipt_started_at FROM report_approvals a
   JOIN delivery_jobs j ON j.company_id=a.company_id AND j.event_key='approval:' || a.id::text
   WHERE a.company_id=$1 AND a.report_id=$2 ORDER BY a.revision
 `,[company,report]);
 const withdraw=async()=>mutate({action:'withdraw',reportId:report,version:(await view(report)).report.version});
 await query('UPDATE auth_user SET email=$1 WHERE id=$2',[recipient,manager.userId]);
 try {
  const draft=await add(report,{amount:'2.00'});
  await mutate({action:'submit',reportId:report,version:draft.report.version});
  await withdraw();
  const {rows:[retired]}=await notices();
  assert.deepEqual([retired.status,retired.attempts],['cancelled',0]);

  await mutate({action:'submit',reportId:report,version:(await view(report)).report.version});
  const {rows:[,current]}=await notices();
  assert.equal(current.status,'pending');
  // Model an unsent job carried over from the old outbox alongside the current notice.
  await query("UPDATE delivery_jobs SET status='pending',next_at='-infinity',created_at='2001-01-01' WHERE id=$1",[retired.id]);
  // A long wait before the first attempt must not eat into the receipt window.
  await query("UPDATE delivery_jobs SET next_at='-infinity',created_at=now()-interval '49 hours' WHERE id=$1",[current.id]);
  assert.equal(current.receipt_started_at,null);
  await withCommentMailFixture(async aws=>{
   assert.equal((await runJobs(fetch,1,'company')).processed,1);
   const {rows:[stale,reserved]}=await notices();
   assert.deepEqual([stale.status,stale.attempts],['cancelled',0]);
   assert.deepEqual([reserved.status,reserved.managed_phase,reserved.attempts],['retry','unknown',1]);
   assert.ok(reserved.receipt_started_at);
   assert.deepEqual(aws.emailRequests.map(({key})=>key),['claim-'+current.id]);

   await withdraw();
   const {rows:[,unknown]}=await notices();
   assert.deepEqual([unknown.status,unknown.managed_phase],['retry','unknown']);
   await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[current.id]);
   assert.equal((await runJobs(fetch,1,'company')).processed,1);
   assert.deepEqual(aws.receiptReads,['claim-'+current.id]);
   assert.equal(aws.emailRequests.length,1);
   const {rows:[,reconciled]}=await notices();
   assert.deepEqual([reconciled.status,reconciled.attempts],['provider_accepted',1]);
   assert.equal(reconciled.receipt_started_at,reserved.receipt_started_at);
  },{emailResponses:['lost']});
 } finally {
  await query('UPDATE auth_user SET email=$1 WHERE id=$2',[account.email,manager.userId]);
 }
});

test('approval notice admission and retries share a company backlog limit',async()=>{
 const who='foreignQuota', owner=people[who], reviewer=people.foreignAdmin;
 const {rows:[{currency}]}=await query<{currency:string}>('SELECT currency FROM companies WHERE id=$1',[second]);
 const fixtureCategory=randomUUID();
 await query("INSERT INTO categories(id,company_id,name) VALUES($1,$2,'Approval backlog fixture')",[fixtureCategory,second]);
 const fixture=await query<{id:string;event_key:string}>(`
  WITH reports AS (
   INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision)
   SELECT gen_random_uuid(),$1,$2,'Synthetic approval backlog',$4,'submitted',1
   FROM generate_series(1,100) RETURNING id
  ), approvals AS (
   INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id)
   SELECT gen_random_uuid(),$1,id,1,'manager',$3 FROM reports RETURNING id,report_id
  )
  INSERT INTO delivery_jobs(id,company_id,event_key,payload,next_at,status)
  SELECT gen_random_uuid(),$1,'approval:' || id::text,$5,'infinity',
    CASE WHEN row_number() OVER (ORDER BY id)=1 THEN 'failed' ELSE 'pending' END
  FROM approvals RETURNING id,event_key
 `,[second,owner.id,reviewer.id,currency,seal({to:'approval-budget@example.invalid',subject:'Fixture',text:'Fixture'})]);
 const ids=fixture.rows.map(({id})=>id), keys=fixture.rows.map(({event_key})=>event_key);
 const notices=(report:string)=>query<{id:string;status:string}>(`
   SELECT j.id,j.status FROM report_approvals a
   JOIN delivery_jobs j ON j.company_id=a.company_id AND j.event_key='approval:' || a.id::text
   WHERE a.company_id=$1 AND a.report_id=$2
 `,[second,report]);
 const retryFixture=async(status:number)=>{
  const failed=(await query<{id:string}>("SELECT id FROM delivery_jobs WHERE id=ANY($1) AND status='failed'",[ids])).rows[0];
  await result(await settingsPOST(request('/api/settings','foreignAdmin',{action:'retryDelivery',id:failed.id})),status);
 };
 const draftSubmission=async()=>{
  const reportId=await create(who);
  const draft=await add(reportId,{amount:'2.00',currency,categoryId:fixtureCategory,costCenterId:null},who);
  return {action:'submit',reportId,version:draft.report.version};
 };
 try {
  const drafts=[await draftSubmission(),await draftSubmission()];
  const submissions=await Promise.all(drafts.map(draft=>mutate(draft,who)));
  assert.deepEqual(submissions.map(({state})=>state),['submitted','submitted']);
  const queued=await Promise.all(drafts.map(({reportId})=>notices(reportId)));
  assert.equal(queued.flatMap(({rows})=>rows).length,1);
  await retryFixture(409);

  const other=await create(), draft=await add(other,{amount:'2.00'});
  await mutate({action:'submit',reportId:other,version:draft.report.version});
  const eligible=(await query(`
   SELECT j.id FROM delivery_jobs j JOIN report_approvals a ON j.event_key='approval:' || a.id::text
   WHERE j.company_id=$1 AND a.report_id=$2 AND j.status='pending'
  `,[company,other])).rows[0];
  assert.ok(eligible);
  await mutate({action:'withdraw',reportId:other,version:(await view(other)).report.version});

  const admitted=drafts[queued.findIndex(({rows})=>rows.length>0)].reportId;
  await mutate({action:'withdraw',reportId:admitted,version:(await view(admitted,who)).report.version},who);
  assert.equal((await notices(admitted)).rows[0].status,'cancelled');
  await retryFixture(200);

  // A full legacy outbox must leave room for a current notice even before a worker runs.
  await query("UPDATE report_approvals SET decision='revoked' WHERE company_id=$1 AND ('approval:' || id::text)=ANY($2)",[second,keys]);
  const afterUpgrade=await draftSubmission();
  await mutate(afterUpgrade,who);
  assert.equal((await notices(afterUpgrade.reportId)).rows[0].status,'pending');
  await mutate({action:'withdraw',reportId:afterUpgrade.reportId,version:(await view(afterUpgrade.reportId,who)).report.version},who);

  const receiptId=ids[0], recipient='approval-budget@example.invalid';
  const {rows:[account]}=await query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[reviewer.userId]);
  const storedRequest=sealRequest(JSON.stringify({to:[recipient],subject:'Fixture',text:'Fixture'}));
  await query(`
   UPDATE delivery_jobs SET status='uncertain',managed_phase='unknown',managed_request=$3,attempts=1,
     approval_receipt_started_at=now(),
     next_at=CASE WHEN id=$2 THEN '-infinity'::timestamptz ELSE 'infinity'::timestamptz END
   WHERE id=ANY($1)
  `,[ids,receiptId,storedRequest]);
  const blocked=await draftSubmission();
  await mutate(blocked,who);
  assert.equal((await notices(blocked.reportId)).rowCount,0);
  await query('UPDATE auth_user SET email=$1 WHERE id=$2',[recipient,reviewer.userId]);
  try {
   await withCommentMailFixture(async aws=>{
    await runJobs(fetch,1,'company');
    assert.deepEqual(aws.receiptReads,['claim-'+receiptId]);
    assert.equal(aws.emailRequests.length,0);

    await query("UPDATE delivery_jobs SET approval_receipt_started_at=now()-interval '49 hours',next_at='-infinity' WHERE id=ANY($1)",[ids]);
    const fresh=await draftSubmission();
    await mutate(fresh,who);
    const {rows:[queued]}=await notices(fresh.reportId);
    assert.equal(queued.status,'pending');
    await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[queued.id]);
    assert.equal((await runJobs(fetch,1,'company')).processed,1);
    assert.deepEqual(aws.emailRequests.map(({key})=>key),['claim-'+queued.id]);
    assert.deepEqual(aws.receiptReads,['claim-'+receiptId]);
    const {rows:[expired]}=await query<{
     status:string;attempts:number;parked:boolean;managed_phase:string;managed_request:string;last_error:string;
    }>(`
     SELECT status,attempts,next_at='infinity' AS parked,managed_phase,managed_request,last_error
     FROM delivery_jobs WHERE id=$1
    `,[receiptId]);
    assert.deepEqual([expired.status,expired.attempts,expired.parked,expired.managed_phase,expired.managed_request],
     ['uncertain',1,true,'unknown',storedRequest]);
    assert.match(expired.last_error,/receipt lookup window ended without confirmation/);
   });
  } finally {
   await query('UPDATE auth_user SET email=$1 WHERE id=$2',[account.email,reviewer.userId]);
  }
 } finally {
  await query('DELETE FROM delivery_attempts WHERE job_id=ANY($1)',[ids]);
  await query('DELETE FROM delivery_jobs WHERE id=ANY($1)',[ids]);
  const removed=await query<{report_id:string}>(`
   DELETE FROM report_approvals WHERE company_id=$1 AND ('approval:' || id::text)=ANY($2) RETURNING report_id
  `,[second,keys]);
  await query('DELETE FROM expense_reports WHERE company_id=$1 AND id=ANY($2)',[second,removed.rows.map(({report_id})=>report_id)]);
 }
});

test('reviewer access follows the current report assignment',async()=>{
 const id=await create(),draft=await add(id,{amount:'3.00'});
 const image=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(237).png().toBuffer();
 const receipt=await result(await uploadBytes(id,draft.lines[0].id,image,'image/png','review-receipt.png'),201);
 const downloadReceipt=(who:string)=>download(request('/api/receipts/'+receipt.id,who),{params:Promise.resolve({id:receipt.id})});
 const listed=async(who:string)=>{
  const listing=await result(await GET(request('/api/claims?size=100',who)));
  return listing.reports.some((report:{id:string})=>report.id===id);
 };
 const assertNoAccess=async(who:string)=>{
  assert.equal(await listed(who),false);
  assert.equal((await GET(request('/api/claims?id='+id,who))).status,404);
  await mutate({action:'comment',reportId:id,body:'Review note'},who,404);
  assert.equal((await downloadReceipt(who)).status,404);
 };
 await mutate({action:'submit',reportId:id,version:(await view(id)).report.version});
 await query('UPDATE team_members SET manager=false WHERE company_id=$1 AND team_id=$2 AND member_id=$3',[company,team,people.manager.id]);
 try{
  const originalComment=await mutate({action:'comment',reportId:id,body:'Review note'},'manager',201);
  const submitted=await view(id),approval=submitted.approvals.find((item:{stage:string})=>item.stage==='manager');
  await query('UPDATE memberships SET active=false WHERE id=$1',[people.manager.id]);
  await mutate({action:'reassign',reportId:id,version:submitted.report.version,approvalId:approval.id,approverId:people.unassigned.id},'admin');
  await query('UPDATE memberships SET active=true WHERE id=$1',[people.manager.id]);
  await assertNoAccess('manager');
  assert.equal(await listed('unassigned'),true);
  const current=await view(id,'unassigned');
  assert.ok(current.comments.some((comment:{id:string})=>comment.id===originalComment.commentId));
  assert.equal((await downloadReceipt('unassigned')).status,200);
  const reply=await mutate({action:'comment',reportId:id,body:'Owner reply'},'owner',201);
  const notices=await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2',[company,`report-comment:${reply.commentId}:%`]);
  assert.deepEqual(notices.rows.map(row=>unseal(row.payload).to),['batch-b-unassigned@example.test']);
  const commentKeys=[originalComment.commentId,reply.commentId].map(commentId=>`report-comment:${commentId}:%`);
  await query("UPDATE delivery_jobs SET next_at='infinity' WHERE company_id=$1 AND event_key LIKE ANY($2)",[company,commentKeys]);
  const due=(await query<{day:string}>('SELECT current_date::text AS day')).rows[0].day;
  await mutate({action:'dueDate',reportId:id,dueDate:due,version:(await view(id)).report.version},'admin');
  await runTick();
  const reminderKey=`report-due:${id}:%`;
  const queuedReminders=(await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2',[company,reminderKey])).rows;
  assert.deepEqual(queuedReminders.map(row=>unseal(row.payload).to).sort(),['batch-b-owner@example.test','batch-b-unassigned@example.test']);
  await query("UPDATE memberships SET role='employee' WHERE id=$1",[people.unassigned.id]);
  await assertNoAccess('unassigned');
  await query("UPDATE delivery_jobs SET next_at=now()-interval '1 minute' WHERE company_id=$1 AND event_key LIKE $2",[company,reminderKey]);
  await query("UPDATE delivery_jobs SET next_at=now()-interval '1 minute' WHERE company_id=$1 AND event_key LIKE ANY($2)",[company,commentKeys]);
  await runJobs(undefined,4);
  const reminders=(await query<{payload:string;status:string}>('SELECT payload,status FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2',[company,reminderKey])).rows;
  assert.deepEqual(Object.fromEntries(reminders.map(row=>[unseal(row.payload).to,row.status])),{
   'batch-b-owner@example.test':'qa_blocked',
   'batch-b-unassigned@example.test':'cancelled',
  });
  const comments=(await query<{payload:string;status:string}>('SELECT payload,status FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE ANY($2)',[company,commentKeys])).rows;
  assert.deepEqual(Object.fromEntries(comments.map(row=>[unseal(row.payload).to,row.status])),{
   'batch-b-owner@example.test':'qa_blocked',
   'batch-b-unassigned@example.test':'cancelled',
  });
  await query("UPDATE memberships SET role='manager' WHERE id=$1",[people.unassigned.id]);
  let review=await view(id,'unassigned');
  await mutate({action:'start_review',reportId:id,version:review.report.version,revision:review.report.revision},'unassigned');
  review=await view(id,'unassigned');
  await mutate({action:'decide',reportId:id,version:review.report.version,revision:review.report.revision,stage:'manager',decision:'changes_requested',reason:'Clarify the expense purpose.'},'unassigned');
  assert.equal((await view(id,'unassigned')).report.state,'changes_requested');
  await mutate({action:'revise',reportId:id,version:(await view(id)).report.version});
  assert.equal((await view(id)).report.state,'draft');
  await assertNoAccess('unassigned');
 }finally{
  await query('UPDATE memberships SET active=true WHERE id=$1',[people.manager.id]);
  await query("UPDATE memberships SET role='manager' WHERE id=$1",[people.unassigned.id]);
  await query('UPDATE team_members SET manager=true WHERE company_id=$1 AND team_id=$2 AND member_id=$3',[company,team,people.manager.id]);
 }
});

test('comment notices coalesce, expire and stay within each company budget', async context => {
 const tenant=randomUUID();
 await query("INSERT INTO companies(id,name,currency) VALUES($1,'Comment delivery fixtures','EUR')",[tenant]);
 await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,1000)',[tenant]);
 for(const [alias,source,role] of [['noticeOwner','owner','employee'],['noticeAdmin','admin','admin']]){
  const id=randomUUID();
  people[alias]={...people[source],id,company:tenant};
  await query('INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,$4)',[id,tenant,people[source].userId,role]);
 }
 const comment=(reportId:string,body:string,who='noticeAdmin')=>mutate({action:'comment',reportId,body},who,201);
 const notices=(companyId:string,reportId:string)=>query<{id:string;status:string;payload:string;managed_request:string|null}>(`
   SELECT j.id,j.status,j.payload,j.managed_request FROM delivery_jobs j
   JOIN report_comments cm ON cm.company_id=j.company_id AND cm.id::text=split_part(j.event_key,':',2)
   WHERE j.company_id=$1 AND cm.report_id=$2 AND j.event_key LIKE 'report-comment:%'
 `,[companyId,reportId]);
 const retryNotice=(id:string)=>settingsPOST(request('/api/settings','noticeAdmin',{action:'retryDelivery',id}));
 const report=await create('noticeOwner');
 await ask(report);
 const first=await comment(report,'Initial note');
 const {rows:[original]}=await notices(tenant,report);
 assert.ok(original);
 for(let index=0;index<12;index++) await comment(report,`Pending note ${index}`);
 assert.deepEqual((await notices(tenant,report)).rows,[original]);
 assert.equal((await query('SELECT 1 FROM comment_notice_coverage WHERE job_id=$1',[original.id])).rowCount,12);
 const managedRequest=sealRequest(JSON.stringify({to:[unseal(original.payload).to]}));
 await query("UPDATE delivery_jobs SET status='retry',managed_phase='prepared',managed_request=$2,attempts=1 WHERE id=$1",[original.id,managedRequest]);
 await comment(report,'Follow-up note');
 const last=await comment(report,'Another follow-up');
 const saved=(await view(report,'noticeOwner')).comments as {id:string}[];
 assert.equal(saved.length,15);
 assert.deepEqual((await notices(tenant,report)).rows,[{...original,status:'retry',managed_request:managedRequest}]);
 assert.equal((await query('SELECT 1 FROM comment_notice_coverage WHERE job_id=$1 AND comment_id=$2',
  [original.id,last.commentId])).rowCount,1);

 // Leave only the comment covered after the throttle visible.
 const coveredBeforeThrottle=saved.filter(({id})=>id!==last.commentId).map(({id})=>id);
 assert.ok(coveredBeforeThrottle.includes(first.commentId));
 await query('UPDATE report_comments SET removed_at=now() WHERE id=ANY($1::uuid[])',[coveredBeforeThrottle]);
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[original.id]);

 // Save a visible comment after the worker has read eligibility, before cancellation.
 await query('UPDATE report_comments SET removed_at=now() WHERE id=$1',[last.commentId]);
 const pool=getPool(), realConnect=pool.connect.bind(pool);
 let checkouts=0;
 let coveredDuringClaim=false;
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length || ++checkouts!==4) return Reflect.apply(realConnect,undefined,args);
  connect.mock.restore();
  return (async ()=>{
   const claimed=(await notices(tenant,report)).rows[0];
   assert.equal(claimed.status,'processing');
   const {commentId}=await comment(report,'Comment saved during the delivery claim');
   coveredDuringClaim=Boolean((await query(
    'SELECT 1 FROM comment_notice_coverage WHERE job_id=$1 AND comment_id=$2',[original.id,commentId],
   )).rowCount);
   return realConnect();
  })();
 });
 try { await runJobs(undefined,1,'company'); }
 finally { connect.mock.restore(); }
 assert.ok(coveredDuringClaim);
 assert.deepEqual((await notices(tenant,report)).rows,[{...original,status:'retry',managed_request:managedRequest}]);
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[original.id]);
 await runJobs(undefined,1,'company');
 assert.equal((await notices(tenant,report)).rows[0].status,'qa_blocked');

 await comment(report,'Employee reply','noticeOwner');
 await comment(report,'Employee follow-up','noticeOwner');
 const replies=(await notices(tenant,report)).rows.filter(job=>job.id!==original.id);
 assert.equal(replies.length,1);
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[replies[0].id]);
 await runJobs(undefined,1,'company');
 assert.equal((await notices(tenant,report)).rows.find(job=>job.id===replies[0].id)?.status,'qa_blocked');

 // A newer job for this recipient blocks a manual retry of the earlier one.
 await query("UPDATE delivery_jobs SET status='failed' WHERE id=$1",[original.id]);
 await comment(report,'A later note');
 const replacement=(await notices(tenant,report)).rows.find(job=>job.status==='pending');
 assert.ok(replacement);
 assert.equal((await retryNotice(original.id)).status,409);

 const a=await create('noticeOwner'),b=await create('noticeOwner'),failedReport=await create('noticeOwner');
 for(const id of [a,b,failedReport])await ask(id);
 await comment(failedReport,'Notice awaiting an administrator retry');
 const {rows:[failed]}=await notices(tenant,failedReport);
 assert.ok(failed);
 await query("UPDATE delivery_jobs SET status='failed' WHERE id=$1",[failed.id]);
 const fillers=await query<{id:string}>(`
   INSERT INTO delivery_jobs(id,company_id,event_key,payload,status,managed_phase,managed_request,next_at,provider_id)
   SELECT gen_random_uuid(),$1,'report-comment:'||gen_random_uuid()::text||':fixture@example.test',
     '','uncertain','unknown',$2,now(),'fixture-provider' FROM generate_series(1,18)
   RETURNING id
 `,[tenant,managedRequest]);
 await Promise.all([comment(a,'First report note'),comment(b,'Second report note')]);
 assert.equal((await view(a,'noticeOwner')).comments.length,1);
 assert.equal((await view(b,'noticeOwner')).comments.length,1);
 const admitted=[...(await notices(tenant,a)).rows,...(await notices(tenant,b)).rows];
 assert.equal(admitted.length,1);
 assert.equal((await retryNotice(failed.id)).status,409);

 const other=await create('foreign');
 await ask(other);
 await comment(other,'Other company note','foreignAdmin');
 const {rows:[otherNotice]}=await notices(second,other);
 assert.ok(otherNotice);
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[otherNotice.id]);
 await runJobs(undefined,1,'company');
 assert.equal((await notices(second,other)).rows[0].status,'qa_blocked');

 const fillerIds=fillers.rows.map(job=>job.id);
 await query("UPDATE delivery_jobs SET created_at=now()-interval '25 hours' WHERE id=ANY($1)",[fillerIds]);
 await query("UPDATE delivery_jobs SET created_at=now()-interval '25 hours' WHERE id=$1",[replacement.id]);
 await runJobs(undefined,0);
 assert.equal((await notices(tenant,report)).rows.find(job=>job.id===replacement.id)?.status,'expired');
 const reconciled=await query<{status:string;next_at:string;managed_request:string;provider_id:string}>(
   'SELECT status,next_at::text,managed_request,provider_id FROM delivery_jobs WHERE id=ANY($1)',[fillerIds]);
 assert.equal(reconciled.rows.length,18);
 assert.ok(reconciled.rows.every(job=>job.status==='uncertain' && job.next_at!=='infinity'
   && job.managed_request===managedRequest && job.provider_id==='fixture-provider'));
 const freshReport=await create('noticeOwner');
 await ask(freshReport);
 await comment(freshReport,'A new notice after expiry');
 assert.equal((await notices(tenant,freshReport)).rows.length,1);
 await result(await retryNotice(failed.id));
 assert.equal((await notices(tenant,failedReport)).rows[0].status,'retry');

 await query(`
   INSERT INTO delivery_jobs(id,company_id,event_key,payload,status)
   SELECT gen_random_uuid(),$1,'report-comment:'||gen_random_uuid()::text||':fixture@example.test','','provider_accepted'
   FROM generate_series(1,100)
 `,[tenant]);
 const dailyReport=await create('noticeOwner');
 await ask(dailyReport);
 await comment(dailyReport,'Saved after the daily limit');
 assert.equal((await view(dailyReport,'noticeOwner')).comments.length,1);
 assert.equal((await notices(tenant,dailyReport)).rows.length,0);

 const legacyReport=await create('noticeOwner');
 const legacyIds=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
 const {to,subject,text}=unseal(original.payload);
 await query(`INSERT INTO report_comments(id,company_id,report_id,author_id,body)
   SELECT id,$2,$3,$4,'Legacy note' FROM unnest($1::uuid[]) AS comments(id)`,[legacyIds,tenant,legacyReport,people.noticeAdmin.id]);
 const legacy=(await query<{id:string}>(`INSERT INTO delivery_jobs
   (id,company_id,event_key,payload,status,managed_phase,managed_request,next_at)
   SELECT gen_random_uuid(),$1,'report-comment:'||anchor||':'||$2,$3,status,phase,body,due
   FROM (VALUES ($4::text,'pending',NULL,NULL,'-infinity'::timestamptz),
     ($5,'pending',NULL,NULL,now()),($6,'queued','receipted',$8,'infinity'),
     ($7,'retry','unknown',$8,now())) AS jobs(anchor,status,phase,body,due)
   RETURNING id`,[tenant,to,seal({to,subject,text}),...legacyIds,managedRequest])).rows;
 const backlog=(await query<{id:string}>(`
   WITH reports AS (
     INSERT INTO expense_reports(id,company_id,owner_id,title,currency)
     SELECT gen_random_uuid(),$1,$2,'Existing comment notice','EUR' FROM generate_series(1,21)
     RETURNING id
   ), comments AS (
     INSERT INTO report_comments(id,company_id,report_id,author_id,body)
     SELECT gen_random_uuid(),$1,id,$3,'Existing note' FROM reports RETURNING id
   )
   INSERT INTO delivery_jobs(id,company_id,event_key,payload,status,next_at,managed_phase,managed_request)
   SELECT gen_random_uuid(),$1,'report-comment:'||id||':'||$4,$5,'retry',now(),'unknown',$6
   FROM comments RETURNING id
 `,[tenant,people.noticeOwner.id,people.noticeAdmin.id,to,seal({to,subject,text}),managedRequest])).rows;
 const otherLegacy=await create('foreign');
 await ask(otherLegacy);
 await comment(otherLegacy,'Other company notice during the upgrade','foreignAdmin');
 const {rows:[otherLegacyNotice]}=await notices(second,otherLegacy);
 assert.ok(otherLegacyNotice);
 const migration=await readFile(new URL('../drizzle/0016_comment_notice_coverage.sql',import.meta.url),'utf8');
 const [lockComments,lockJobs,,,coalesce]=migration.split('--> statement-breakpoint');
 await transaction(async client=>{
  await client.query(lockComments);
  await client.query(lockJobs);
  await client.query(coalesce);
 });
 const retained=await query<{count:number}>(`
  SELECT count(*)::int FROM delivery_jobs
  WHERE company_id=$1 AND event_key LIKE 'report-comment:%' AND status IN ('pending','retry')
 `,[tenant]);
 assert.equal(retained.rows[0].count,20);
 const overflow=await query<{id:string}>(`
  SELECT id FROM delivery_jobs WHERE id=ANY($1::uuid[])
    AND status='uncertain' AND comment_notice_receipt_only AND managed_request=$2
 `,[backlog.map(row=>row.id),managedRequest]);
 assert.ok(overflow.rowCount);
 await query('UPDATE report_comments SET removed_at=now() WHERE id=$1',[legacyIds[0]]);
 await runJobs(undefined,1,'company');
 const afterLegacy=(await notices(tenant,legacyReport)).rows.filter(job=>legacy.some(row=>row.id===job.id));
 assert.equal(afterLegacy.length,4);
 assert.deepEqual(afterLegacy.map(job=>job.status).sort(),['cancelled','qa_blocked','queued','uncertain']);
 assert.equal(afterLegacy.find(job=>job.status==='queued')?.managed_request,managedRequest);
 const excess=afterLegacy.find(job=>job.status==='uncertain');
 assert.ok(excess);
 assert.equal(excess.managed_request,managedRequest);
 await withCommentMailFixture(async aws=>{
  // One receipt-only job was interrupted after claiming. It must still look up the receipt.
  await query("UPDATE delivery_jobs SET status='processing',next_at='-infinity' WHERE id=$1",[excess.id]);
  await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[overflow.rows[0].id]);
  await runJobs(fetch,2,'company');
  assert.deepEqual(aws.receiptReads.sort(),['claim-'+excess.id,'claim-'+overflow.rows[0].id].sort());
  assert.equal(aws.emailRequests.length,0);
 });
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[otherLegacyNotice.id]);
 await runJobs(undefined,1,'company');
 assert.equal((await notices(second,otherLegacy)).rows[0].status,'qa_blocked');
 await query("UPDATE delivery_jobs SET next_at='infinity' WHERE company_id=$1",[tenant]);
});

test('comment delivery rechecks access before reserving and reserves with a busy application pool', async context=>{
 const owner=people.foreignQuota;
 const report=await create('foreignQuota');
 const throttleReport=await create('foreignQuota');
 const backoffReport=await create('foreignQuota');
 const otherReport=await create('owner');
 for(const id of [report,throttleReport,backoffReport,otherReport])await ask(id);
 const otherComment=await mutate({action:'comment',reportId:otherReport,body:'Another company notice'},'admin',201);
 const {rows:[otherNotice]}=await query<{id:string}>(
  'SELECT id FROM delivery_jobs WHERE event_key LIKE $1',[`report-comment:${otherComment.commentId}:%`],
 );
 assert.ok(otherNotice);
 await query("UPDATE delivery_jobs SET next_at='infinity' WHERE id=$1",[otherNotice.id]);
 const recipient='comment-reservation@example.invalid';
 const {rows:[account]}=await query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[owner.userId]);
 const addNotice=async(reportId=report)=>{
  const anchor=randomUUID(), id=randomUUID();
  await query("INSERT INTO report_comments(id,company_id,report_id,author_id,body) VALUES($1,$2,$3,$4,'Fixture note')",
   [anchor,owner.company,reportId,people.foreignAdmin.id]);
  const payload=seal({to:recipient,subject:'Comment on a report',text:'A new comment was saved.',
   report:{id:reportId,recipientId:owner.id}});
  await query("INSERT INTO delivery_jobs(id,company_id,event_key,payload,next_at) VALUES($1,$2,$3,$4,'-infinity')",
   [id,owner.company,`report-comment:${anchor}:${recipient}`,payload]);
  return {anchor,id};
 };
 const readJob=async(id:string)=>(await query(
  'SELECT status,managed_phase,managed_request,attempts FROM delivery_jobs WHERE id=$1',[id],
 )).rows[0];
 await query('UPDATE auth_user SET email=$1 WHERE id=$2',[recipient,owner.userId]);
 try {
  await withCommentMailFixture(async aws=>{
   const denied=await addNotice();
   const pool=getPool(), realConnect=pool.connect.bind(pool);
   let checkouts=0, removed=false;
   const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
    if(args.length || ++checkouts!==4)return Reflect.apply(realConnect,undefined,args);
    connect.mock.restore();
    return (async()=>{
     removed=Boolean((await query('UPDATE report_comments SET removed_at=now() WHERE id=$1',[denied.anchor])).rowCount);
     return realConnect();
    })();
   });
   try { await runJobs(fetch,1,'company'); }
   finally { connect.mock.restore(); }
   assert.ok(removed);
   assert.deepEqual(await readJob(denied.id),{status:'cancelled',managed_phase:null,managed_request:null,attempts:0});
   assert.equal(aws.emailRequests.length+aws.receiptReads.length,0);

   const allowed=await addNotice();
   const occupied=[];
   try {
    for(let i=1;i<(pool.options.max??5);i++)occupied.push(await pool.connect());
    await runJobs(async(input,init)=>{
     const reservationPool=getCommentNoticeReservationPool();
     const {rows:[reserved]}=await reservationPool.query(
      'SELECT managed_phase,managed_request,attempts FROM delivery_jobs WHERE id=$1',[allowed.id],
     );
     assert.deepEqual([reserved.managed_phase,Boolean(reserved.managed_request),reserved.attempts],['unknown',true,1]);
     await assert.rejects(reservationPool.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE NOWAIT',[owner.company]),
      {code:'55P03'});
     return fetch(input,init);
    },1,'company');
   } finally { for(const client of occupied)client.release(); }
   assert.equal((await readJob(allowed.id)).status,'queued');
   assert.deepEqual(aws.emailRequests.map(({key})=>key),['claim-'+allowed.id]);

   const aged=await addNotice(), interrupted=await addNotice();
   const storedBody=sealRequest(JSON.stringify({to:[recipient],subject:'Comment on a report',text:'Fixture',html:'<p>Fixture</p>'}));
   await query(`
    UPDATE delivery_jobs SET created_at=now()-interval '25 hours',managed_phase='unknown',
      managed_request=$3,attempts=1,status=CASE WHEN id=$1 THEN 'retry' ELSE 'processing' END
    WHERE id IN ($1,$2)
   `,[aged.id,interrupted.id,storedBody]);
   await runJobs(fetch,2,'company');
   assert.deepEqual(aws.receiptReads.sort(),['claim-'+aged.id,'claim-'+interrupted.id].sort());
   assert.equal(aws.emailRequests.length,1);
   for(const {id} of [aged,interrupted]){
    assert.deepEqual(await readJob(id),{status:'uncertain',managed_phase:'unknown',managed_request:storedBody,attempts:1});
   }
   const receiptOnly=await query('SELECT 1 FROM delivery_jobs WHERE id=ANY($1::uuid[]) AND comment_notice_receipt_only',
    [[aged.id,interrupted.id]]);
   assert.equal(receiptOnly.rowCount,2);
   await query(`
    UPDATE delivery_jobs SET created_at=now()-interval '49 hours',next_at='-infinity'
    WHERE id=ANY($1::uuid[])
   `,[[aged.id,interrupted.id]]);
   await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[otherNotice.id]);
   await runJobs(fetch,1,'company');
   assert.equal((await readJob(otherNotice.id)).status,'qa_blocked');
   assert.equal(aws.receiptReads.length,2);
   const parked=await query(`
    SELECT 1 FROM delivery_jobs WHERE id=ANY($1::uuid[]) AND status='uncertain'
      AND next_at='infinity' AND managed_phase='unknown' AND managed_request=$2
   `,[[aged.id,interrupted.id],storedBody]);
   assert.equal(parked.rowCount,2);

   const throttled=await addNotice(throttleReport);
   let followUpId:string|undefined;
   let reservedRequest:unknown;
   const throttleConnect=context.mock.method(pool,'connect',(...args:unknown[])=>{
    if(args.length || aws.emailRequests.at(-1)?.status!==429)return Reflect.apply(realConnect,undefined,args);
    throttleConnect.mock.restore();
    return (async()=>{
     const inFlight=await readJob(throttled.id);
     assert.equal(inFlight.status,'processing');
     assert.equal(inFlight.managed_phase,'unknown');
     reservedRequest=inFlight.managed_request;
     const followUp=await mutate({action:'comment',reportId:throttleReport,body:'Saved while the gateway throttle is being finalized'},
      'foreignAdmin',201);
     followUpId=followUp.commentId;
     return realConnect();
    })();
   });
   try { await runJobs(fetch,1,'company'); }
   finally { throttleConnect.mock.restore(); }
   assert.ok(followUpId && reservedRequest);
   assert.deepEqual(await readJob(throttled.id),
    {status:'retry',managed_phase:'prepared',managed_request:reservedRequest,attempts:1});
   assert.equal((await query('SELECT 1 FROM comment_notice_coverage WHERE job_id=$1 AND comment_id=$2',
    [throttled.id,followUpId])).rowCount,1);
   assert.equal((await query('SELECT 1 FROM delivery_jobs WHERE event_key LIKE $1',[`report-comment:${followUpId}:%`])).rowCount,0);
   await query('UPDATE report_comments SET removed_at=now() WHERE id=$1',[throttled.anchor]);
   await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[throttled.id]);
   await runJobs(fetch,1,'company');
   assert.equal((await readJob(throttled.id)).status,'queued');
   const requests=aws.emailRequests.filter(({key})=>key==='claim-'+throttled.id);
   assert.deepEqual(requests.map(({status})=>status),[429,202]);
   assert.equal(requests[0].body,requests[1].body);
   assert.equal((await readJob(throttled.id)).managed_request,reservedRequest);

   const ambiguous=await addNotice(backoffReport);
   await runJobs(fetch,1,'company');
   const backedOff=await readJob(ambiguous.id);
   assert.equal(backedOff.status,'retry');
   assert.equal(backedOff.managed_phase,'unknown');
   assert.ok(backedOff.managed_request);
   const followUp=await mutate({action:'comment',reportId:backoffReport,body:'Saved during notification backoff'},
    'foreignAdmin',201);
   assert.equal((await query('SELECT 1 FROM comment_notice_coverage WHERE job_id=$1 AND comment_id=$2',
    [ambiguous.id,followUp.commentId])).rowCount,1);
   assert.deepEqual(await readJob(ambiguous.id),backedOff);
   assert.equal((await query('SELECT 1 FROM delivery_jobs WHERE event_key LIKE $1',
    [`report-comment:${followUp.commentId}:%`])).rowCount,0);
   await query('UPDATE report_comments SET removed_at=now() WHERE id=$1',[ambiguous.anchor]);
   await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE id=$1",[ambiguous.id]);
   await runJobs(fetch,1,'company');
   assert.equal((await readJob(ambiguous.id)).status,'queued');
   const replays=aws.emailRequests.filter(({key})=>key==='claim-'+ambiguous.id);
   assert.deepEqual(replays.map(({status})=>status),[503,202]);
   assert.equal(replays[0].body,replays[1].body);
   assert.equal((await readJob(ambiguous.id)).managed_request,backedOff.managed_request);
  },{emailResponses:[202,429,202,503]});
 } finally { await query('UPDATE auth_user SET email=$1 WHERE id=$2',[account.email,owner.userId]); }
});

test('removed comments and withdrawn reports cancel unsent notices for recipients who still have access', async () => {
 const withdrawn=await create();
 const commented=await create();
 for(const id of [withdrawn,commented]) {
  const draft=await add(id,{amount:'2.00'});
  await mutate({action:'submit',reportId:id,version:draft.report.version});
 }
 const due=(await query<{day:string}>('SELECT current_date::text AS day')).rows[0].day;
 await mutate({action:'dueDate',reportId:withdrawn,dueDate:due,version:(await view(withdrawn)).report.version},'admin');
 await runTick();
 const created=await mutate({action:'comment',reportId:commented,body:'Pending review note'},'manager',201);
 const targets=[`report-due:${withdrawn}:%`,`report-comment:${created.commentId}:%`];
 const jobs=()=>query<{payload:string;status:string}>('SELECT payload,status FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE ANY($2)',[company,targets]);
 const queued=(await jobs()).rows;
 assert.equal(queued.length,3);
 assert.ok(queued.every(({payload,status})=>unseal(payload).report&&status==='pending'));

 await mutate({action:'remove_comment',reportId:commented,commentId:created.commentId,version:(await view(commented)).report.version},'manager');
 await mutate({action:'withdraw',reportId:withdrawn,version:(await view(withdrawn)).report.version});
 assert.equal((await view(commented)).report.state,'submitted');
 assert.equal((await view(withdrawn)).report.state,'draft');
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE company_id=$1 AND event_key LIKE ANY($2)",[company,targets]);
 let submissions=0;
 await runJobs(async () => {submissions++;return Response.json({status:'queued'});},queued.length);
 assert.equal(submissions,0);
 assert.deepEqual((await jobs()).rows.map(({status})=>status),['cancelled','cancelled','cancelled']);
});

test('withdrawal and correction cancel decision emails about superseded revisions', async () => {
 const withdrawn=await create();
 const corrected=await create();
 for(const id of [withdrawn,corrected]) {
  const draft=await add(id,{amount:'2.00'});
  await mutate({action:'submit',reportId:id,version:draft.report.version});
  let v=await view(id,'manager');
  await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');
  v=await view(id,'manager');
  await mutate({action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'approved'},'manager');
 }
 const financeReview=await view(corrected,'finance');
 await mutate({action:'decide',reportId:corrected,version:financeReview.report.version,revision:1,stage:'finance',decision:'approved'},'finance');
 const finishedFinanceNotices=await query<{status:string;attempts:number}>(`
   SELECT status,attempts FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE $2
 `,[company,`decision:${corrected}:1:manager:%`]);
 assert.deepEqual(finishedFinanceNotices.rows,[{status:'cancelled',attempts:0},{status:'cancelled',attempts:0}]);
 const targeted=[`decision:${withdrawn}:1:manager:%`,`decision:${corrected}:1:finance`];
 const readJobs=()=>query<{status:string; attempts:number}>(`
   SELECT status,attempts FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE ANY($2)
 `,[company,targeted]);
 const queued=(await readJobs()).rows;
 assert.equal(queued.length,3);
 assert.ok(queued.every(job=>job.status==='pending'));
 await mutate({action:'withdraw',reportId:withdrawn,version:(await view(withdrawn)).report.version});
 await mutate({action:'correct',reportId:corrected,version:(await view(corrected,'finance')).report.version},'finance');
 await query("UPDATE delivery_jobs SET next_at='-infinity' WHERE company_id=$1 AND event_key LIKE ANY($2)",[company,targeted]);
 await runJobs(undefined,queued.length);
 assert.ok((await readJobs()).rows.every(job=>job.status==='cancelled'&&job.attempts===0));
});

test('operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped',async()=>{
 const id=await create();const added=await add(id,{amount:'5.00'});lineId=added.lines[0].id;let v=await view(id);
 const today=String((await query('SELECT current_date::text AS day')).rows[0].day);
 await ask(id);await mutate({action:'dueDate',reportId:id,version:v.report.version,dueDate:today},'admin');v=await view(id);assert.equal(String(v.report.due_date).slice(0,10),today);
 const image=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(321).png().toBuffer();const receipt=await result(await uploadBytes(id,lineId,image,'image/png','recovery.png'),201);await query("INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values,source,receipt_id,field,confidence,state) VALUES($1,$2,$3,$4,$5::jsonb,'ocr',$6,'amount',92,'ok')",[randomUUID(),company,lineId,people.owner.userId,JSON.stringify({value:'5.00'}),receipt.id]);const duplicate=await add(id,{amount:'5.00'});await result(await uploadBytes(id,duplicate.lines.at(-1)!.id,image,'image/png','same-recovery.png'),201);
 v=await view(id);for(const flag of v.exceptions.filter((e:{severity:string;decision?:unknown})=>e.severity==='block'&&!e.decision)){assert.equal(flag.overridable,true,JSON.stringify(flag));await ask(id);await mutate({action:'override',reportId:id,version:v.report.version,lineId:flag.lineId,type:flag.type,evidence:flag.evidence,reason:'Reviewed receipt recovery test evidence; approved as a separate legitimate expense'},'manager');v=await view(id);}assert.ok(v.exceptions.filter((e:{severity:string})=>e.severity==='block').every((e:{decision?:{reason:string}})=>Boolean(e.decision?.reason)));
 await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:v.report.revision},'manager');v=await view(id);
 const commentVersion=v.report.version,comment=await mutate({action:'comment',reportId:id,version:commentVersion,body:'Please confirm the cost centre.'},'manager',201);assert.ok(comment.commentId);assert.equal((await view(id)).comments[0].body,'Please confirm the cost centre.');assert.equal((await view(id)).report.version,commentVersion);assert.equal((await GET(request('/api/claims?id='+id,'peer'))).status,404);await mutate({action:'edit_comment',reportId:id,commentId:comment.commentId,version:commentVersion,body:'Please confirm the approved cost centre.'},'owner',403);await mutate({action:'edit_comment',reportId:id,commentId:comment.commentId,version:commentVersion,body:'Please confirm the approved cost centre.'},'manager');let commentView=await view(id);assert.equal(commentView.comments[0].body,'Please confirm the approved cost centre.');assert.equal(commentView.comments[0].edited,true);assert.equal(Number((await query("SELECT count(*)::int AS n FROM report_comment_history WHERE comment_id=$1 AND action='edited' AND body=$2",[comment.commentId,'Please confirm the cost centre.'])).rows[0].n),1);await mutate({action:'remove_comment',reportId:id,commentId:comment.commentId,version:commentView.report.version},'manager');commentView=await view(id);assert.equal(commentView.comments[0].body,null);assert.ok(commentView.comments[0].removed_at);assert.equal(Number((await query("SELECT count(*)::int AS n FROM report_comment_history WHERE comment_id=$1 AND action='removed' AND body=$2",[comment.commentId,'Please confirm the approved cost centre.'])).rows[0].n),1);assert.doesNotMatch(JSON.stringify(commentView.comments),/Please confirm/);const ocrMarker='OCR-RAW-SECRET-CLAIM-TEST';await query('UPDATE receipt_jobs SET result=$1::jsonb WHERE company_id=$2 AND receipt_id=$3',[JSON.stringify({rawText:ocrMarker}),company,receipt.id]);const auditRecords=JSON.stringify((await query('SELECT action,target FROM foundation_audit WHERE company_id=$1',[company])).rows),reportAuditRecords=JSON.stringify((await query('SELECT action,detail FROM report_audit_links WHERE company_id=$1',[company])).rows);for(const auditText of [auditRecords,reportAuditRecords])for(const secret of ['Please confirm the cost centre.','Please confirm the approved cost centre.','Synthetic-claims-password-123',people.owner.cookie,ocrMarker,image.toString('base64'),receipt.sha256,'18.40'])assert.ok(!auditText.includes(secret),`audit data leaked ${secret===people.owner.cookie?'session cookie':secret}`);const adminComment=await mutate({action:'comment',reportId:id,version:commentView.report.version,body:'Admin edit authorization marker'},'manager',201);const adminView=await view(id,'admin');assert.equal(adminView.comments.find((item:{id:string})=>item.id===adminComment.commentId).canManage,true);await mutate({action:'edit_comment',reportId:id,commentId:adminComment.commentId,version:adminView.report.version,body:'Admin updated authorization marker'},'admin');assert.equal((await query("SELECT actor_id FROM report_comment_history WHERE comment_id=$1 AND action='edited'",[adminComment.commentId])).rows[0].actor_id,people.admin.id);
 const filtered=await result(await GET(request(`/api/claims?page=0&size=10&status=manager_review&q=Client&category=${category}`,'manager')));assert.ok(filtered.reports.some((r:{id:string})=>r.id===id));assert.ok(filtered.statusTotals.some((r:{state:string})=>r.state==='manager_review'));
 const tick=await runTick();assert.ok(Number(tick.queued)>=1);assert.equal((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE report_id=$1 AND due_date=$2',[id,today])).rows[0].n,1);
 const staleReport=await create();await query("UPDATE expense_reports SET title='Restore stale override source' WHERE id=$1",[staleReport]);v=await add(staleReport,{amount:'11.00'});const missingReceipt=v.exceptions.find((e:{type:string})=>e.type==='missing_receipt');assert.ok(missingReceipt);await ask(staleReport);await mutate({action:'override',reportId:staleReport,version:v.report.version,lineId:missingReceipt.lineId,type:missingReceipt.type,evidence:missingReceipt.evidence,reason:'Reviewed before the amount changed'},'manager');v=await add(staleReport,{lineId:missingReceipt.lineId,amount:'12.00'});assert.ok(v.exceptions.some((e:{type:string;decision?:unknown})=>e.type==='missing_receipt'&&!e.decision));
 v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'finance',decision:'approved'},'finance');
 await result(await exportPOST(request('/api/export','finance',{})));v=await view(id);await mutate({action:'archive',reportId:id,version:v.report.version},'finance');v=await view(id);assert.equal(v.report.state,'archived');await mutate({action:'restore',reportId:id,version:v.report.version},'finance');v=await view(id);assert.equal(v.report.state,'exported');
 for(const who of ['owner','manager','finance','admin'])assert.equal((await download(request('/api/receipts/'+receipt.id,who),{params:Promise.resolve({id:receipt.id})})).status,200);
 assert.equal((await download(request('/api/receipts/'+receipt.id,'peer'),{params:Promise.resolve({id:receipt.id})})).status,404);assert.equal((await download(request('/api/receipts/'+receipt.id,'foreign'),{params:Promise.resolve({id:receipt.id})})).status,404);
 const downloaded=await download(request('/api/receipts/'+receipt.id,'owner'),{params:Promise.resolve({id:receipt.id})});assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),image);
 const categoryKey='category-import-'+randomUUID(),categoryCsv='name,threshold_minor\nTransport,10000';
 const preview=await result(await importPOST(request('/api/import','admin',{type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(preview.errorCount,0);assert.equal(preview.valid,1);
 assert.equal((await importPOST(request('/api/import','admin',{type:'categories',csv:'name,threshold_minor\nDifferent,100'},{'Idempotency-Key':categoryKey}))).status,409);
 const wideCsv=`name,threshold_minor\n${'X'.repeat(17000)},100`,widePreview=await result(await importPOST(request('/api/import','admin',{type:'categories',csv:wideCsv},{'Idempotency-Key':'wide-import-'+randomUUID()})));assert.equal(widePreview.errorCount,1);
 const applied=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(applied.appliedCount,1);
 const previewReplay=await result(await importPOST(request('/api/import','admin',{type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(previewReplay.replayed,true);assert.equal(previewReplay.result.appliedCount,1);await query("UPDATE memberships SET role='admin' WHERE id=$1",[people.peer.id]);assert.equal((await importPOST(request('/api/import','peer',{type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey}))).status,409);await query("UPDATE memberships SET role='employee' WHERE id=$1",[people.peer.id]);
 const replay=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(replay.replayed,true);assert.equal((await query("SELECT count(*)::int AS n FROM categories WHERE company_id=$1 AND name='Transport'",[company])).rows[0].n,1);
 assert.deepEqual(replay.result,{batchId:applied.batchId,appliedCount:applied.appliedCount,ids:applied.ids});
 assert.equal((await query('SELECT csv FROM csv_import_batches WHERE id=$1',[applied.batchId])).rows[0].csv,'');
 // Simulate an applied record from before raw CSV was discarded on apply.
 await query("UPDATE csv_import_batches SET csv=$2,created_at=now()-interval '25 hours' WHERE id=$1",[applied.batchId,categoryCsv]);
 const legacyReplay=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));
 assert.deepEqual(legacyReplay,replay,'applied replay survives the preview retention cutoff');
 const badEmployeeKey='bad-employee-'+randomUUID(),badEmployee=await result(await importPOST(request('/api/import','admin',{type:'employees',csv:'email,role,team_id\nnot-an-email,employee,'},{'Idempotency-Key':badEmployeeKey})));assert.equal(badEmployee.errorCount,1);assert.equal((await importPOST(request('/api/import','admin',{action:'apply',type:'employees',csv:'email,role,team_id\nnot-an-email,employee,'},{'Idempotency-Key':badEmployeeKey}))).status,409);
 const employeeKey='employee-import-'+randomUUID(),employeeCsv=`email,role,team_id\nimport-${randomUUID()}@example.test,employee,`;
 const employeePreview=await result(await importPOST(request('/api/import','admin',{type:'employees',csv:employeeCsv},{'Idempotency-Key':employeeKey})));assert.equal(employeePreview.errorCount,0);const employeeApplied=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'employees',csv:employeeCsv},{'Idempotency-Key':employeeKey})));assert.equal(employeeApplied.appliedCount,1);const employeeReplayResponse=await importPOST(request('/api/import','admin',{action:'apply',type:'employees',csv:employeeCsv},{'Idempotency-Key':employeeKey})),employeeReplayBody=await employeeReplayResponse.json() as {replayed:boolean};assert.equal(employeeReplayBody.replayed,true);
 const expenseReport=await create(),expenseRow=`${expenseReport},Rail tickets,2026-11-20,${category},Client travel,12.34,EUR,1,,false,,Imported safely`,expenseCsv=`report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes\n${expenseRow}\n${expenseRow}`;
 const expenseKey='expense-import-'+randomUUID(),expensePreview=await result(await importPOST(request('/api/import','owner',{type:'expenses',csv:expenseCsv},{'Idempotency-Key':expenseKey})));assert.equal(expensePreview.errorCount,0);assert.ok(expensePreview.rows[1].duplicates.length>0);
 await result(await importPOST(request('/api/import','owner',{action:'apply',type:'expenses',csv:expenseCsv},{'Idempotency-Key':expenseKey})));const expenseReplay=await result(await importPOST(request('/api/import','owner',{action:'apply',type:'expenses',csv:expenseCsv},{'Idempotency-Key':expenseKey})));assert.equal(expenseReplay.replayed,true);
 const reminderReport=randomUUID();await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,due_date) VALUES($1,$2,$3,'Restore reminder source','EUR','submitted',current_date+7)",[reminderReport,company,people.owner.id]);await query("UPDATE receipt_jobs SET status='queued',last_error=NULL WHERE company_id=$1",[company]);
 const backup=await result(await backupGET(request('/api/recovery','admin')));assert.equal(backup.format,'claim-company-backup-v1');assert.ok(backup.bytes.some((b:{id:string;sha256:string})=>b.id===receipt.id&&b.sha256));assert.equal(backup.tables.receipts.some((r:Record<string,unknown>)=>'original_base64'in r),false);assert.equal(backup.bytes.filter((b:{id:string})=>b.id===receipt.id).length,1);assert.ok(backup.tables.receipt_jobs.some((r:Record<string,unknown>)=>r.status==='queued'),'backup fixture must include a queued receipt job');
 const beforeCompanyCount=Number((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n),injected=JSON.parse(JSON.stringify(backup)) as {tables:{teams:Record<string,unknown>[]}} & Record<string,unknown>;injected.tables.teams[0]['name") SELECT 1 --']='leak';signBackup(injected);assert.equal((await restorePOST(request('/api/recovery','admin',injected))).status,400);assert.equal(Number((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n),beforeCompanyCount);
 assert.ok(backup.tables.report_revisions.length,'backup fixture must include a revision');const changed=JSON.parse(JSON.stringify(backup)) as {tables:{report_revisions:{snapshot:Record<string,unknown>}[]}} & Record<string,unknown>;changed.tables.report_revisions[0].snapshot.tampered='yes';signBackup(changed);assert.equal((await restorePOST(request('/api/recovery','admin',changed))).status,400);
 assert.ok(backup.tables.export_batches.length,'backup fixture must include a finance export');const corrupted=JSON.parse(JSON.stringify(backup)) as {tables:{export_batches:{csv_bytes_base64:string}[]}} & Record<string,unknown>,bytes=Buffer.from(corrupted.tables.export_batches[0].csv_bytes_base64,'base64');bytes[0]^=1;corrupted.tables.export_batches[0].csv_bytes_base64=bytes.toString('base64');signBackup(corrupted);assert.equal((await restorePOST(request('/api/recovery','admin',corrupted))).status,400);
 const plain=JSON.parse(JSON.stringify(backup)) as {company:Record<string,unknown>;signature?:string;sha256?:string} & Record<string,unknown>;delete plain.signature;plain.company.name='tampered';plain.sha256=createHash('sha256').update(JSON.stringify(plain)).digest('hex');assert.equal((await restorePOST(request('/api/recovery','admin',plain))).status,400);
 const sourceCounts:Record<string,number>={};for(const table of ['memberships','teams','team_members','categories','cost_centers','expense_reports','expense_lines','receipts','receipt_jobs','report_revisions','report_approvals','report_comments','report_comment_history','export_batches','delivery_jobs','csv_import_batches','report_due_reminders'])sourceCounts[table]=Number((await query(`SELECT count(*)::int AS n FROM "${table}" WHERE company_id=$1`,[company])).rows[0].n);const sourceBytes=(await query('SELECT id,original FROM receipts WHERE company_id=$1 ORDER BY id',[company])).rows.map(r=>({id:r.id,digest:createHash('sha256').update(r.original as Buffer).digest('hex')}));
 const sourceReport=(await query('SELECT id,title,created_at FROM expense_reports WHERE company_id=$1 AND id=$2',[company,id])).rows[0];const restored=await result(await restorePOST(request('/api/recovery','admin',backup)));assert.equal(restored.restored,true);assert.equal(restored.receiptSha256Verified,Number(restored.counts.receipts));
 const legacy=structuredClone(backup);
 assert.ok(backup.tables.csv_import_batches.some((row:{id:string})=>row.id===applied.batchId));
 assert.ok(backup.tables.csv_import_batches.every((row:{status:string;csv:string})=>row.status==='applied'&&row.csv===''));
 const legacyApplied=legacy.tables.csv_import_batches.find((row:{id:string})=>row.id===applied.batchId);
 legacyApplied.csv=categoryCsv;
 const legacyPreview=(await query('SELECT * FROM csv_import_batches WHERE id=$1',[widePreview.batchId])).rows[0];
 assert.equal(legacyPreview.status,'previewed');
 legacy.tables.csv_import_batches.push(legacyPreview);
 assert.ok(legacy.tables.report_due_reminders.length,'legacy fixture includes a reminder row');
 for(const reminder of legacy.tables.report_due_reminders)delete reminder.report_revision;
 const legacyRestore=await result(await restorePOST(request('/api/recovery','admin',signBackup(legacy))));
 assert.equal(legacyRestore.counts.csv_import_batches,backup.tables.csv_import_batches.length);
 const savedImport=(await query('SELECT csv,result FROM csv_import_batches WHERE company_id=$1 AND idempotency_key=$2',[legacyRestore.companyId,categoryKey])).rows[0];
 assert.equal(savedImport.csv,'');
 assert.deepEqual(savedImport.result,replay.result);
 assert.equal(legacyRestore.counts.report_due_reminders,legacy.tables.report_due_reminders.length);
 const legacyReminders=await query('SELECT report_revision FROM report_due_reminders WHERE company_id=$1',[legacyRestore.companyId]);
 assert.ok(legacyReminders.rows.every(row=>row.report_revision===0));
 const queuedJobs=backup.tables.receipt_jobs.filter((r:Record<string,unknown>)=>['queued','running'].includes(String(r.status))).length;assert.equal(Number((await query("SELECT count(*)::int AS n FROM receipt_jobs WHERE company_id=$1 AND status='failed' AND last_error='Restored copy'",[restored.companyId])).rows[0].n),queuedJobs);
 for(const [table,count] of Object.entries(sourceCounts))assert.equal(Number((await query(`SELECT count(*)::int AS n FROM "${table}" WHERE company_id=$1`,[company])).rows[0].n),count);assert.deepEqual((await query('SELECT id,original FROM receipts WHERE company_id=$1 ORDER BY id',[company])).rows.map(r=>({id:r.id,digest:createHash('sha256').update(r.original as Buffer).digest('hex')})),sourceBytes);
 for(const revision of restored.revisions){const row=(await query('SELECT snapshot,sha256,created_at FROM report_revisions WHERE company_id=$1 AND id=$2',[restored.companyId,revision.revisionId])).rows[0];assert.equal(createHash('sha256').update(stableJson(row.snapshot)).digest('hex'),row.sha256);assert.equal(row.sha256,revision.restoredSha256);}
 for(const sourceRevision of backup.tables.report_revisions){if(!sourceRevision.supersedes_id)continue;const sourceReportRow=backup.tables.expense_reports.find((r:Record<string,unknown>)=>r.id===sourceRevision.report_id),previousSource=backup.tables.report_revisions.find((r:Record<string,unknown>)=>r.id===sourceRevision.supersedes_id);if(!sourceReportRow||!previousSource)continue;const mappedReport=(await query(`SELECT id FROM expense_reports WHERE company_id=$1 AND title=$2 AND date_trunc('milliseconds',created_at)=date_trunc('milliseconds',$3::timestamptz)`,[restored.companyId,sourceReportRow.title,sourceReportRow.created_at])).rows[0];if(!mappedReport)continue;const current=(await query('SELECT supersedes_id FROM report_revisions WHERE company_id=$1 AND report_id=$2 AND revision=$3',[restored.companyId,mappedReport.id,sourceRevision.revision])).rows[0],previous=(await query('SELECT id FROM report_revisions WHERE company_id=$1 AND report_id=$2 AND revision=$3',[restored.companyId,mappedReport.id,previousSource.revision])).rows[0];assert.equal(current.supersedes_id,previous.id);}
 const restoredReport=(await query(`SELECT id,created_at FROM expense_reports WHERE company_id=$1 AND title=$2 AND date_trunc('milliseconds',created_at)=date_trunc('milliseconds',$3::timestamptz)`,[restored.companyId,sourceReport.title,sourceReport.created_at])).rows[0];assert.ok(restoredReport);assert.equal(new Date(String(restoredReport.created_at)).toISOString(),new Date(String(sourceReport.created_at)).toISOString());assert.ok((await query("SELECT 1 FROM foundation_audit WHERE company_id=$1 AND action='report.created' AND target=$2",[restored.companyId,restoredReport.id])).rowCount);const restoredDetail=await result(await GET(request('/api/claims?id='+restoredReport.id,'admin',undefined,{'x-claim-company':restored.companyId})));assert.ok(restoredDetail.exceptions.some((e:{type:string;decision?:{reason:string}})=>e.type==='identical_receipt'&&Boolean(e.decision?.reason)));const restoredEdit=(await query('SELECT e.receipt_id FROM expense_line_edits e JOIN expense_lines l ON l.company_id=e.company_id AND l.id=e.line_id WHERE e.company_id=$1 AND e.source=\'ocr\' ORDER BY e.id LIMIT 1',[restored.companyId])).rows[0];assert.ok(restoredEdit);assert.notEqual(restoredEdit.receipt_id,receipt.id);assert.ok((await query('SELECT 1 FROM receipts WHERE company_id=$1 AND id=$2',[restored.companyId,restoredEdit.receipt_id])).rowCount);
 const restoredStale=(await query("SELECT id FROM expense_reports WHERE company_id=$1 AND title='Restore stale override source'",[restored.companyId])).rows[0];await ask(String(restoredStale.id));const staleView=await result(await GET(request('/api/claims?id='+restoredStale.id,'admin',undefined,{'x-claim-company':restored.companyId})));assert.ok(staleView.exceptions.some((e:{type:string;decision?:unknown})=>e.type==='missing_receipt'&&!e.decision));
 const restoredReceipt=(await query('SELECT rec.id,rec.sha256,r.state FROM receipts rec JOIN expense_lines l ON l.company_id=rec.company_id AND l.id=rec.line_id JOIN expense_reports r ON r.company_id=l.company_id AND r.id=l.report_id WHERE rec.company_id=$1 AND rec.sha256=$2',[restored.companyId,receipt.sha256])).rows[0];assert.ok(restoredReceipt);assert.equal(restoredReceipt.state,'exported');
 const restoredJobsBefore=Number((await query('SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1',[restored.companyId])).rows[0].n);assert.equal((await importPOST(request('/api/import','admin',{action:'apply',type:'categories',csv:'name,threshold_minor\\nReadonly,100'},{'x-claim-company':restored.companyId,'Idempotency-Key':'restored-copy-'+randomUUID()}))).status,409);const settingsReq=(body:Record<string,unknown>)=>settingsPOST(request('/api/settings','admin',body,{'x-claim-company':restored.companyId}));const policy=(await query('SELECT version FROM company_policy WHERE company_id=$1',[restored.companyId])).rows[0];assert.equal((await settingsReq({action:'policy',name:'Readonly',currency:'EUR',receiptThresholdMinor:'1000',version:policy.version})).status,409);assert.equal((await settingsReq({action:'invite',email:`readonly-${randomUUID()}@example.test`,role:'employee'})).status,409);const restoredAdmin=(await query("SELECT id,version FROM memberships WHERE company_id=$1 AND active AND role='admin' LIMIT 1",[restored.companyId])).rows[0],restoredTeam=(await query('SELECT id FROM teams WHERE company_id=$1 LIMIT 1',[restored.companyId])).rows[0];assert.equal((await settingsReq({action:'member',id:restoredAdmin.id,role:'admin',active:true,version:restoredAdmin.version})).status,409);assert.equal((await settingsReq({action:'assignment',teamId:restoredTeam.id,memberId:restoredAdmin.id,manager:false})).status,409);await query("UPDATE receipt_jobs SET status='failed',attempts=1 WHERE company_id=$1 AND receipt_id=$2",[restored.companyId,restoredReceipt.id]);const restoredRetry=await retry(request('/api/receipts/'+restoredReceipt.id+'/ocr','admin',{}, {'x-claim-company':restored.companyId}),{params:Promise.resolve({id:String(restoredReceipt.id)})});assert.equal(restoredRetry.status,409);assert.equal(Number((await query('SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1',[restored.companyId])).rows[0].n),restoredJobsBefore);const uploadResponse=await upload(new Request(`${origin}/api/claims/${randomUUID()}/receipts?lineId=${randomUUID()}`,{method:'POST',headers:{Origin:origin,cookie:people.admin.cookie,'x-claim-company':restored.companyId,'x-claim-version':'1','x-claim-filename':'blocked.png','content-type':'image/png'}}),{params:Promise.resolve({reportId:randomUUID()})});assert.equal(uploadResponse.status,409);
 for(const who of ['owner','manager','finance'])assert.equal((await GET(request('/api/claims?page=0',who,undefined,{'x-claim-company':restored.companyId}))).status,403);const otherCompany=request('/api/claims?page=0','admin',undefined,{'x-claim-company':restored.companyId});assert.equal((await GET(otherCompany)).status,200);assert.equal((await exportPOST(request('/api/export','admin',{}, {'x-claim-company':restored.companyId}))).status,409);
 await runTick();const restoredReminder=(await query("SELECT id FROM expense_reports WHERE company_id=$1 AND title='Restore reminder source'",[restored.companyId])).rows[0];assert.ok(restoredReminder);assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE company_id=$1 AND report_id=$2',[restored.companyId,restoredReminder.id])).rows[0].n),0);assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE company_id=$1 AND report_id=$2',[company,reminderReport])).rows[0].n),1);assert.equal(Number((await query("SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE 'report-due:%'",[restored.companyId])).rows[0].n),0);
});

test('reminder queue survives overdue backlog, approval queue and date filters share report evidence, totals count reports by currency',async()=>{
 const dueYesterday=randomUUID();await query("UPDATE expense_reports SET state='approved' WHERE company_id=$1 AND due_date<current_date",[company]);await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,due_date) VALUES($1,$2,$3,'Due today then overdue','EUR','submitted',current_date)",[dueYesterday,company,people.owner.id]);await runTick();assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE company_id=$1 AND report_id=$2 AND reminder_days=0',[company,dueYesterday])).rows[0].n),1);await query('UPDATE expense_reports SET due_date=current_date-1 WHERE company_id=$1 AND id=$2',[company,dueYesterday]);await runTick();assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE company_id=$1 AND report_id=$2 AND reminder_days=-7',[company,dueYesterday])).rows[0].n),1);
 const before=await result(await GET(request('/api/claims?page=0&size=100','owner'))),beforeDraft=before.statusTotals.find((r:{state:string;currency:string})=>r.state==='draft'&&r.currency==='EUR');const peerTotalsReport=await create('peer');await add(peerTotalsReport,{amount:'9.00'},'peer');const afterPeer=await result(await GET(request('/api/claims?page=0&size=100','owner'))),afterPeerDraft=afterPeer.statusTotals.find((r:{state:string;currency:string})=>r.state==='draft'&&r.currency==='EUR');assert.equal(afterPeerDraft.count,beforeDraft.count);assert.equal(afterPeerDraft.total_minor,beforeDraft.total_minor);
 const totalReport=await create();await add(totalReport,{amount:'1.00'});await add(totalReport,{amount:'2.00'});await add(totalReport,{amount:'3.00'});const after=await result(await GET(request('/api/claims?page=0&size=100','owner'))),draft=after.statusTotals.find((r:{state:string;currency:string})=>r.state==='draft'&&r.currency==='EUR');assert.equal(draft.count,beforeDraft.count+1);assert.equal(BigInt(draft.total_minor)-BigInt(beforeDraft.total_minor),600n);
 const searchFixtures=[['Northwind quarterly travel','Oslo Ferry'],['Acme client visit','Harbor Taxi'],['Cedar equipment','Studio Supply']] as const;const searchIds=[] as string[];for(const [title,merchant] of searchFixtures){const searchId=await create();searchIds.push(searchId);await query('UPDATE expense_reports SET title=$2 WHERE id=$1',[searchId,title]);await add(searchId,{merchant,amount:'9.00'});}for(const [term,expectedId] of [['Oslo Ferry',searchIds[0]],['Acme client visit',searchIds[1]],['Studio Supply',searchIds[2]]] as const){const matches=await result(await GET(request(`/api/claims?page=0&size=100&q=${encodeURIComponent(term)}`,'owner')));assert.ok(matches.reports.some((r:{id:string})=>r.id===expectedId),`search should find ${term}`);}const peerReport=await create('peer');await add(peerReport,{merchant:'Peer private search marker',amount:'9.00'},'peer');const ownerList=await result(await GET(request('/api/claims?page=0&size=100','owner')));assert.ok(!ownerList.reports.some((r:{id:string})=>r.id===peerReport));const privateSearch=await result(await GET(request('/api/claims?page=0&size=100&q=Peer%20private%20search%20marker','owner')));assert.equal(privateSearch.count,0);
 const spanning=await create();await add(spanning,{expenseDate:'2026-01-05',amount:'1.00'});await add(spanning,{expenseDate:'2026-12-20',amount:'2.00'});const june=await result(await GET(request('/api/claims?page=0&size=100&from=2026-06-01&to=2026-06-30','owner')));assert.ok(!june.reports.some((r:{id:string})=>r.id===spanning));
 const queued=await create();await add(queued,{amount:'4.00'});const qview=await view(queued);await mutate({action:'submit',reportId:queued,version:qview.report.version});const queue=await result(await GET(request('/api/claims?page=0&size=100&queue=mine','manager')));assert.ok(queue.reports.some((r:{id:string})=>r.id===queued));const expected=(await query("SELECT report_id FROM report_approvals WHERE company_id=$1 AND approver_id=$2 AND revision=(SELECT revision FROM expense_reports WHERE id=report_approvals.report_id) AND decision='pending'",[company,people.manager.id])).rows.map(r=>String(r.report_id)).sort();assert.deepEqual(queue.reports.filter((r:{state:string})=>r.state!=='draft').map((r:{id:string})=>r.id).sort(),expected);
 const oldReports:string[]=[];for(let i=0;i<201;i++){const id=randomUUID();oldReports.push(id);await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,due_date) VALUES($1,$2,$3,$4,'EUR','submitted',current_date-1)",[id,company,people.owner.id,`Overdue backlog ${i}`]);}await query('INSERT INTO report_due_reminders(company_id,report_id,due_date,reminder_days) SELECT company_id,id,due_date,-7 FROM expense_reports WHERE id=ANY($1::uuid[])',[oldReports]);const upcoming=randomUUID();await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,due_date) VALUES($1,$2,$3,'Seven day reminder','EUR','submitted',current_date+7)",[upcoming,company,people.owner.id]);await runTick();assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE report_id=$1 AND reminder_days=7',[upcoming])).rows[0].n),1);const jobs=Number((await query("SELECT count(*)::int AS n FROM delivery_jobs WHERE event_key LIKE 'report-due:%'")).rows[0].n);await runTick();assert.equal(Number((await query("SELECT count(*)::int AS n FROM delivery_jobs WHERE event_key LIKE 'report-due:%'")).rows[0].n),jobs);
});

test('migrated relational names match the generated Drizzle snapshot',async()=>{
 const snapshot=JSON.parse(await readFile(new URL('../drizzle/meta/0019_snapshot.json',import.meta.url),'utf8')) as {tables:Record<string,{indexes:Record<string,unknown>;foreignKeys:Record<string,unknown>;compositePrimaryKeys:Record<string,unknown>;uniqueConstraints:Record<string,unknown>;checkConstraints:Record<string,unknown>;columns:Record<string,{primaryKey:boolean}>}>};
 for(const tableName of ['companies','csv_import_batches','report_comments','report_comment_history','report_due_reminders']){const table=snapshot.tables[`public.${tableName}`];assert.ok(table,`snapshot missing ${tableName}`);const expectedConstraints=[...Object.keys(table.foreignKeys),...Object.keys(table.compositePrimaryKeys),...Object.keys(table.uniqueConstraints),...Object.keys(table.checkConstraints),...(Object.values(table.columns).some(column=>column.primaryKey)?[`${tableName}_pkey`]:[])].sort();const actualConstraints=(await query<{name:string}>('SELECT conname AS name FROM pg_constraint WHERE conrelid=$1::regclass ORDER BY conname',[tableName])).rows.map(row=>row.name).sort();assert.deepEqual(actualConstraints,expectedConstraints,`${tableName} constraints`);const expectedIndexes=[...Object.keys(table.indexes),...Object.keys(table.compositePrimaryKeys),...Object.keys(table.uniqueConstraints),...(Object.values(table.columns).some(column=>column.primaryKey)?[`${tableName}_pkey`]:[])].sort();const actualIndexes=(await query<{name:string}>('SELECT indexname AS name FROM pg_indexes WHERE schemaname=current_schema() AND tablename=$1 ORDER BY indexname',[tableName])).rows.map(row=>row.name).sort();assert.deepEqual(actualIndexes,expectedIndexes,`${tableName} indexes`);}
});

test('finance queue includes every active finance reviewer and excludes an admin who approved manager review',async()=>{
 const id=await create();await add(id,{amount:'4.00'});let v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'approved'},'manager');const financeQueue=await result(await GET(request('/api/claims?page=0&size=100&queue=mine','financePeer')));assert.ok(financeQueue.reports.some((r:{id:string})=>r.id===id));assert.ok(financeQueue.waitingForMeCount>=1);
 const adminReport=await create();await add(adminReport,{amount:'4.00'});v=await view(adminReport);await mutate({action:'submit',reportId:adminReport,version:v.report.version},'owner');await query("UPDATE report_approvals SET approver_id=$1 WHERE report_id=$2 AND revision=1 AND stage='manager'",[people.admin.id,adminReport]);await query('UPDATE memberships SET active=false WHERE id IN ($1,$2)',[people.finance.id,people.financePeer.id]);try{v=await view(adminReport,'admin');await mutate({action:'start_review',reportId:adminReport,version:v.report.version,revision:1},'admin');v=await view(adminReport,'admin');await mutate({action:'decide',reportId:adminReport,version:v.report.version,revision:1,stage:'manager',decision:'approved'},'admin');const adminQueue=await result(await GET(request('/api/claims?page=0&size=100&queue=mine','admin')));assert.ok(!adminQueue.reports.some((r:{id:string})=>r.id===adminReport));}finally{await query('UPDATE memberships SET active=true WHERE id IN ($1,$2)',[people.finance.id,people.financePeer.id]);}
});

test('fallback administrator can override, receives finance assignment, and correction survives a policy change',async()=>{
 await query("UPDATE memberships SET active=false WHERE id=ANY($1::uuid[])",[[people.manager.id,people.unassigned.id,people.finance.id,people.financePeer.id]]);
 try{
  const id=await create();await add(id,{amount:'20.00'});let v=await view(id);const missing=v.exceptions.find((e:{type:string})=>e.type==='missing_receipt');assert.ok(missing);await ask(id);await mutate({action:'override',reportId:id,version:v.report.version,lineId:missing.lineId,type:missing.type,evidence:missing.evidence,reason:'Fallback administrator reviewed the missing receipt'},'admin');v=await view(id);assert.ok(v.exceptions.find((e:{type:string;decision?:unknown})=>e.type==='missing_receipt')?.decision);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');const approval=(await query("SELECT id,approver_id FROM report_approvals WHERE report_id=$1 AND revision=1 AND stage='manager'",[id])).rows[0],manager=approval.approver_id===people.admin.id?'admin':'adminPeer';v=await view(id,manager);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},manager);v=await view(id,manager);await mutate({action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'approved'},manager);const finance=(await query("SELECT ap.id,m.id AS member_id FROM report_approvals ap JOIN memberships m ON m.company_id=ap.company_id AND m.id=ap.approver_id WHERE ap.report_id=$1 AND ap.revision=1 AND ap.stage='finance'",[id])).rows[0],financeActor=finance.member_id===people.admin.id?'admin':'adminPeer',financeEmail=await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1 AND event_key=$2',[company,`approval:${finance.id}`]);assert.equal(financeEmail.rowCount,1);assert.equal(unseal(financeEmail.rows[0].payload).to,financeActor==='admin'?'batch-b-admin@example.test':'batch-b-adminpeer@example.test');v=await view(id,financeActor);await mutate({action:'decide',reportId:id,version:v.report.version,revision:1,stage:'finance',decision:'approved'},financeActor);await result(await exportPOST(request('/api/export',financeActor,{})));await query('UPDATE company_policy SET receipt_threshold_minor=1500,version=version+1 WHERE company_id=$1',[company]);v=await view(id,financeActor);assert.ok(v.exceptions.some((e:{type:string;decision?:unknown})=>e.type==='missing_receipt'&&!e.decision));assert.equal((await POST(request('/api/claims',financeActor,{action:'correct',reportId:id,version:v.report.version}))).status,200);
 }finally{await query('UPDATE memberships SET active=true WHERE id=ANY($1::uuid[])',[[people.manager.id,people.unassigned.id,people.finance.id,people.financePeer.id]]);}
});

test('only administrators change the company logo, only clean pictures are kept, and backups bring it back',async()=>{
 const draw=(color:string,width=80,height=40)=>sharp({create:{width,height,channels:4,background:color}});
 const send=(image:string|null,who='admin',extra={})=>logoPOST(request('/api/logo',who,{image},extra));
 const png=(await draw('#0a7f6f').withExif({IFD0:{Copyright:'Hidden note'}}).png().toBuffer());
 assert.ok(png.includes('Hidden note'));
 for(const who of ['owner','manager','finance'])assert.equal((await send(png.toString('base64'),who)).status,403);
 assert.equal((await send(png.toString('base64'),'admin',{cookie:''})).status,401);
 assert.equal((await send(png.toString('base64'),'admin',{'x-claim-company':people.foreignAdmin.company})).status,403);
 const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>'),jpeg=await draw('#0a7f6f').jpeg().toBuffer();
 for(const bad of [svg,jpeg,png.subarray(0,60),await draw('#0a7f6f',513,20).png().toBuffer()])assert.equal((await send(bad.toString('base64'))).status,400);
 for(const bad of ['','not base64!',7,undefined])assert.equal((await logoPOST(request('/api/logo','admin',{image:bad}))).status,400);
 assert.equal((await send(Buffer.alloc(700_000).toString('base64'))).status,413);
 assert.equal((await query('SELECT logo_version FROM companies WHERE id=$1',[company])).rows[0].logo_version,null);

 const {version}=await result(await send(png.toString('base64'))),read=(v:string)=>logoGET(new Request(origin+'/api/logo?v='+v));
 const shown=await read(version),bytes=Buffer.from(await shown.arrayBuffer()),kept=await sharp(bytes).metadata();
 assert.equal(shown.headers.get('content-type'),'image/png');assert.equal(shown.headers.get('x-content-type-options'),'nosniff');
 assert.deepEqual([kept.format,kept.width,kept.height,kept.exif],['png',80,80,undefined]);assert.equal(bytes.includes('Hidden note'),false);
 for(const who of ['owner','admin'])assert.equal((await result(await settingsGET(request('/api/settings',who)))).company.logo_version,version);
 assert.equal((await result(await settingsGET(request('/api/settings','foreignAdmin')))).company.logo_version,null);
 // With several companies the sign-in page tells nothing. An open invitation tells its own company.
 assert.deepEqual(await result(await companyGET()),{company:null});
 const token=randomUUID(),hash=createHash('sha256').update(token).digest('hex'),id=randomUUID();
 await query("INSERT INTO invitations(id,company_id,email,role,token_hash,invited_by,expires_at) VALUES($1,$2,'logo@example.invalid','employee',$3,$4,now()+interval '1 day')",[id,company,hash,people.admin.id]);
 assert.equal((await publicCompany(token))?.logo,'/api/logo?v='+version);assert.equal(await publicCompany('wrong'),null);
 await query('UPDATE invitations SET revoked_at=now() WHERE id=$1',[id]);assert.equal(await publicCompany(token),null);await query('DELETE FROM invitations WHERE id=$1',[id]);

 const backup=await result(await backupGET(request('/api/recovery','admin'))),restored=await result(await restorePOST(request('/api/recovery','admin',backup)));
 const copy=(await query('SELECT logo,logo_version FROM companies WHERE id=$1',[restored.companyId])).rows[0];
 assert.deepEqual(copy.logo,bytes);assert.notEqual(copy.logo_version,version);
 const older=structuredClone(backup);delete older.company.logo;delete older.company.logo_version;
 const plain=await result(await restorePOST(request('/api/recovery','admin',signBackup(older))));assert.equal((await query('SELECT logo FROM companies WHERE id=$1',[plain.companyId])).rows[0].logo,null);

 const replaced=await result(await send((await draw('#c2410c').png().toBuffer()).toString('base64')));assert.notEqual(replaced.version,version);assert.equal((await read(version)).status,404);
 await result(await send(null));assert.equal((await read(replaced.version)).status,404);
});

test('foreign company, role and object denials preserve tenant boundaries',async()=>{
 const backup=await result(await backupGET(request('/api/recovery','admin')));for(const who of ['owner','manager','finance']){assert.equal((await backupGET(request('/api/recovery',who))).status,403);assert.equal((await restorePOST(request('/api/recovery',who,backup))).status,403);}
 assert.equal((await restorePOST(request('/api/recovery','foreignAdmin',backup))).status,403);
 for(const who of ['owner','finance'])for(const type of ['categories','employees'])assert.equal((await importPOST(request('/api/import',who,{type,csv:'name,threshold_minor\nNope,100'},{'Idempotency-Key':`denial-${who}-${type}-${randomUUID()}`}))).status,403);
 const peerReport=await create('peer');await add(peerReport,{merchant:'Tenant boundary marker',amount:'7.00'},'peer');const peerLine=(await view(peerReport,'peer')).lines[0];const expenseCsv=`report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes\n${peerReport},Stolen row,2026-11-23,${category},Wrong owner,1.00,EUR,1,,false,,`;const preview=await result(await importPOST(request('/api/import','owner',{type:'expenses',csv:expenseCsv},{'Idempotency-Key':`peer-row-${randomUUID()}`})));assert.ok(preview.errorCount>0);assert.equal((await exportPOST(request('/api/export','owner',{}))).status,403);assert.equal((await exportPOST(request('/api/export','manager',{}))).status,403);
 const peerComment=await POST(request('/api/claims','peer',{action:'comment',reportId,version:1,body:'cross-tenant'}));assert.equal(peerComment.status,404);const privateSearch=await result(await GET(request('/api/claims?page=0&size=100&q=Tenant%20boundary%20marker','owner')));assert.equal(privateSearch.count,0);assert.ok(peerLine.id);
 const batch=(await query('SELECT id FROM export_batches WHERE company_id=$1 ORDER BY version DESC LIMIT 1',[company])).rows[0];assert.ok(batch,'foreign batch denial fixture must include an export');assert.ok([403,404].includes((await exportGET(request(`/api/export?id=${batch.id}&format=csv`,'foreign'))).status));
});

test('an unfinished line with no merchant does not need duplicate expense evidence',async context=>{
 const id=await create();
 await add(id,{merchant:'',amount:'19.00'});
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 let duplicateReads=0;
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length)return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const read=client.query.bind(client),release=client.release.bind(client);
   const mocked=context.mock.method(client,'query',(sql:unknown,...args:unknown[])=>{
    if(typeof sql==='string'&&sql.includes('SELECT source.id AS line_id'))duplicateReads++;
    return Reflect.apply(read,undefined,[sql,...args]);
   });
   context.mock.method(client,'release',(error?:Error|boolean)=>{mocked.mock.restore();release(error);});
   return client;
  });
 });
 try {
  const report=await view(id);
  assert.ok(report.exceptions.some((e:{type:string})=>e.type==='missing_fields'));
  assert.equal(duplicateReads,0);
 } finally {connect.mock.restore();}
});

test('expense edit history and backups retain applied fields and OCR provenance',async()=>{
 const id=await create();
 const draft=await add(id,{amount:''});
 const line=draft.lines[0];
 const image=await readFile(new URL('fixtures/coffee.png',import.meta.url));
 const receipt=await result(await uploadBytes(id,line.id,image,'image/png','edit-history.png'),201);
 await query("UPDATE receipt_jobs SET status='ok',result=$1 WHERE receipt_id=$2",[
  JSON.stringify({amount:{value:'5.00',confidence:94,state:'ok'}}),receipt.id,
 ]);
 await mutate({action:'apply_ocr',reportId:id,version:(await view(id)).report.version,lineId:line.id,receiptId:receipt.id,fields:['amount']});

 await add(id,{lineId:line.id,merchant:'  Fictional rail  ',expenseDate:'2026-11-24',purpose:'  Site visit  ',
  billable:false,notes:'  Rail fare  ',currency:'BHD',amount:'1.2',rate:'2.000000000001',rateDate:'2026-11-24',
  rateConfirmed:true,fixtureLabel:'unused form field'});
 const values={merchant:'Fictional rail',expenseDate:'2026-11-24',categoryId:category,purpose:'Site visit',
  billable:false,costCenterId:center,notes:'Rail fare',currency:'BHD',amount:'1.200',rate:'2.000000000001',rateDate:'2026-11-24'};
 type HistoryEdit={id:string;line_id:string;actor_id:string;source:string;values:Record<string,unknown>;
  receipt_id:string|null;field:string|null;confidence:number|null;state:string|null};
 const {rows:edits}=await query<HistoryEdit & {created_at:Date}>(
  'SELECT * FROM expense_line_edits WHERE company_id=$1 AND line_id=$2',[company,line.id],
 );
 const updated=edits.find(edit=>edit.source==='user'&&edit.values.merchant===values.merchant);
 assert.ok(updated);
 assert.deepEqual(updated.values,values);
 assert.equal(updated.actor_id,people.owner.userId);
 const ocr=edits.find(edit=>edit.source==='ocr');
 assert.ok(ocr);

 const legacyValues={merchant:'Fictional cafe',amount:'9.00',billable:true};
 const legacyEdits=[
  {input:{currency:'EUR',rate:'2.5',rateDate:'2026-11-20'},applied:{currency:'EUR',rate:'1',rateDate:null}},
  {input:{rate:'2.5',rateDate:'2026-11-20'},applied:{currency:'EUR',rate:'1',rateDate:null}},
  {input:{currency:'BHD',rate:'2.5',rateDate:'2026-11-20'},applied:{currency:'BHD',rate:'2.5',rateDate:'2026-11-20'}},
  {input:{currency:'BHD',rate:'',rateDate:'2026-11-20'},applied:{currency:'BHD',rate:null,rateDate:null}},
 ].map(edit=>({...edit,id:randomUUID()}));
 for(const edit of legacyEdits){
  await query('INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values) VALUES($1,$2,$3,$4,$5)',[
   edit.id,company,line.id,people.owner.userId,JSON.stringify({...legacyValues,...edit.input,reportId:id,action:'line',fixtureLabel:'older form field'}),
  ]);
 }
 const backup=await result(await backupGET(request('/api/recovery','admin')));
 const exported=backup.tables.expense_line_edits as (HistoryEdit & {created_at:string})[];
 const current=exported.find(edit=>edit.id===updated.id);
 assert.ok(current);
 assert.deepEqual(current.values,values);
 assert.equal(current.actor_id,updated.actor_id);
 assert.equal(current.line_id,line.id);
 assert.equal(new Date(current.created_at).getTime(),updated.created_at.getTime());
 for(const edit of legacyEdits){
  const legacy=exported.find(row=>row.id===edit.id);
  assert.ok(legacy);
  assert.deepEqual(legacy.values,{...legacyValues,...edit.applied});
  assert.equal(legacy.actor_id,people.owner.userId);
 }
 const provenance=exported.find(edit=>edit.id===ocr.id);
 assert.ok(provenance);
 assert.deepEqual([provenance.source,provenance.receipt_id,provenance.field,provenance.confidence,provenance.state,provenance.values],
  ['ocr',receipt.id,'amount',94,'ok',{value:'5.00'}]);
});

test('three 9.9 MB receipts are backed up once each and restore under the size limit',async context=>{
 const id=await create(),fixture=await readFile(new URL('fixtures/coffee.png',import.meta.url)),receiptIds:string[]=[];
 for(let i=0;i<3;i++){const viewNow=await add(id,{amount:`${i+1}.00`}),line=viewNow.lines.at(-1)!,source=await sharp(fixture).resize(321+i).jpeg({quality:80}).toBuffer(),large=Buffer.concat([source,Buffer.alloc(9_900_000-source.length)]);const receipt=await result(await uploadBytes(id,line.id,large,'image/jpeg',`large-${i}.jpg`),201);receiptIds.push(receipt.id);}
 const started=performance.now(),backupResponse=await backupGET(request('/api/recovery','admin')),backupBytes=Buffer.from(await backupResponse.arrayBuffer()),backup=JSON.parse(backupBytes.toString('utf8')) as {bytes:{id:string;base64:string}[];tables:{receipts:Record<string,unknown>[]};signature:string};assert.equal(backupResponse.status,200);for(const receiptId of receiptIds){const byteRows=backup.bytes.filter(r=>r.id===receiptId);assert.equal(byteRows.length,1);assert.equal(backup.tables.receipts.some(r=>r.id===receiptId&&'original_base64'in r),false);assert.equal(backupBytes.toString('utf8').split(byteRows[0].base64).length-1,1);}
 const backedUp=performance.now(),restored=await result(await restorePOST(request('/api/recovery','admin',backup)));assert.equal(restored.receiptSha256Verified,Number(restored.counts.receipts));console.log(`Large receipt backup+restore: ${backupBytes.length} bytes, ${(performance.now()-started).toFixed(0)} ms total; backup ${(backedUp-started).toFixed(0)} ms`);

 // Use a second member for padding so the company backup cap can be reached
 // even when this test runs alone and the first member hits its receipt quota.
 const paddingReport=await create('admin');
 const cap=64*1024*1024;
 let padding=Math.floor((cap-backupBytes.length-64*1024)*3/4);
 for(let count=0;padding>0;count++){
  const row=await add(paddingReport,{amount:`${count+1}.00`},'admin'),line=row.lines.at(-1)!;
  const source=await sharp(fixture).resize(290+count).jpeg().toBuffer();
  const size=Math.min(9_900_000,padding);
  if(size<source.length)break;
  await result(await uploadBytes(paddingReport,line.id,Buffer.concat([source,Buffer.alloc(size-source.length)]),'image/jpeg',`padding-${count}.jpg`,'admin'),201);
  padding-=size;
 }
 const nearCapResponse=await backupGET(request('/api/recovery','admin'));
 if(nearCapResponse.status!==200)assert.fail(await nearCapResponse.text());
 const nearCapBytes=Buffer.from(await nearCapResponse.arrayBuffer());
 assert.ok(nearCapBytes.length<cap&&cap-nearCapBytes.length<128*1024);
 const nearCap=JSON.parse(nearCapBytes.toString('utf8'));
 const nearCapRestore=await result(await restorePOST(request('/api/recovery','admin',nearCap)));
 assert.equal(nearCapRestore.receiptSha256Verified,Number(nearCapRestore.counts.receipts));

 const revisionId=randomUUID();
 await query(`INSERT INTO report_revisions(id,company_id,report_id,revision,created_by,snapshot,sha256)
   VALUES($1,$2,$3,1,$4,jsonb_build_object('fixture',repeat('f',$5::integer)),repeat('a',64))`,
   [revisionId,company,id,people.owner.userId,30*1024*1024]);
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 let oversizedRows=0;
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length)return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const read=client.query.bind(client),release=client.release.bind(client);
   const mocked=context.mock.method(client,'query',async(sql:unknown,...args:unknown[])=>{
    const result=await Reflect.apply(read,undefined,[sql,...args]);
    if(typeof sql==='string'&&sql.includes('FROM "report_revisions"')&&sql.includes('ctid=$2::tid')){
     assert.ok(result.rows[0]?.row===null,'PostgreSQL returns no oversized metadata payload');
     oversizedRows++;
    }
    return result;
   });
   context.mock.method(client,'release',(error?:Error|boolean)=>{mocked.mock.restore();release(error);});
   return client;
  });
 });
 try {
  await result(await backupGET(request('/api/recovery','admin')),413);
  assert.equal(oversizedRows,1);
 } finally {
  connect.mock.restore();
 }
});

test('receipt upload capacity is reserved before reading and released after interruption', {timeout:10_000}, async context => {
 const report=await create();
 const draft=await add(report);
 const line=draft.lines[0].id;
 const bytes=new Uint8Array(await readFile(new URL('fixtures/coffee.png',import.meta.url)));
 const realTimeout=AbortSignal.timeout.bind(AbortSignal);
 const deadlines:AbortController[]=[];
 context.mock.method(AbortSignal,'timeout',(ms:number)=>{
   if(ms!==30_000)return realTimeout(ms);
   const deadline=new AbortController();
   deadlines.push(deadline);
   return deadline.signal;
 });

 const post=(body:ReadableStream<Uint8Array>,signal?:AbortSignal)=>{
   const init:RequestInit & {duplex:'half'}={
     method:'POST',duplex:'half',body,signal,
     headers:{
       Origin:origin,cookie:people.owner.cookie,'x-claim-company':company,
       'x-claim-version':String(draft.report.version),'x-claim-filename':'coffee.png','content-type':'image/png',
     },
   };
   return upload(new Request(`${origin}/api/claims/${report}/receipts?lineId=${line}`,init),{params:Promise.resolve({reportId:report})});
 };
 const holdBody=()=>{
   const abort=new AbortController();
   const waiting=Promise.withResolvers<void>();
   let source!:ReadableStreamDefaultController<Uint8Array>;
   let started=false;
   let cancelled=false;
   const body=new ReadableStream<Uint8Array>({
     start(controller){source=controller;},
     pull(controller){
       if(started)waiting.resolve();
       else {
         started=true;
         controller.enqueue(bytes.subarray(0,1));
       }
     },
     cancel(){cancelled=true;},
   },{highWaterMark:0});
   const response=post(body,abort.signal);
   return {
     response,
     waiting:Promise.race([waiting.promise,response.then(res=>assert.fail(`Upload returned ${res.status} before reading the fixture`))]),
     abort:()=>abort.abort(),
     close:()=>source.error(new Error('Fixture cleanup')),
     cancelled:()=>cancelled,
   };
 };
 const first=holdBody();
 const held=[first];
 try {
   await first.waiting;
   const second=holdBody();
   held.push(second);
   await second.waiting;

   let reads=0;
   const overflow=new ReadableStream<Uint8Array>({
     pull(controller){reads++;controller.enqueue(bytes);controller.close();},
   },{highWaterMark:0});
   assert.equal((await post(overflow)).status,503);
   assert.equal(reads,0);

   first.abort();
   assert.equal((await result(await first.response,408)).error,'Receipt upload was cancelled.');
   assert.ok(first.cancelled());
   await result(await uploadBytes(report,line,Buffer.from([0]),'image/png','invalid.png'),415);
   const replacement=holdBody();
   held.push(replacement);
   await replacement.waiting;

   deadlines[1].abort();
   assert.equal((await result(await second.response,408)).error,'Receipt upload timed out.');
   assert.ok(second.cancelled());
   // The replacement is still waiting while both successful uploads reuse the freed slot.
   await result(await uploadBytes(report,line,Buffer.from(bytes),'image/png','coffee.png'),201);
   await result(await uploadBytes(report,line,Buffer.from(bytes),'image/png','another-coffee.png'),201);
 } finally {
   for(const fixture of held)fixture.close();
   await Promise.allSettled(held.map(fixture=>fixture.response));
 }
});

test('the company receipt allowance includes retained originals and concurrent uploads', async context => {
 const who = 'foreignAdmin';
 const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
 const hash = createHash('sha256').update(bytes).digest('hex');
 const fields = { categoryId: '', costCenterId: '', currency: 'CAD' };
 const report = await create(who);
 const retained = await add(report, fields, who);
 const retainedLine = retained.lines[0].id;
 await mutate({ action: 'remove_line', reportId: report, version: retained.report.version, lineId: retainedLine }, who);
 const first = await add(report, fields, who);
 const recipient='foreign';
 const evidenceCategory=randomUUID();
 await query("INSERT INTO categories(id,company_id,name) VALUES($1,$2,'Frozen evidence fixture')",[evidenceCategory,second]);
 const evidenceReport=await create(recipient);
 const evidenceDraft=await add(evidenceReport,{...fields,categoryId:evidenceCategory,amount:'2.00'},recipient);
 const evidenceLine=evidenceDraft.lines[0].id;
 const evidenceBytes=await sharp({create:{width:5,height:7,channels:3,background:'steelblue'}}).png().toBuffer();
 const evidence=await result(await uploadBytes(evidenceReport,evidenceLine,evidenceBytes,'image/png','frozen-receipt.png',recipient),201);
 const readyToFreeze=await view(evidenceReport,recipient);
 assert.deepEqual(readyToFreeze.exceptions.filter((flag:{severity:string})=>flag.severity==='block'),[]);
 await mutate({action:'submit',reportId:evidenceReport,version:readyToFreeze.report.version},recipient);
 let evidenceView=await view(evidenceReport,who);
 await mutate({action:'start_review',reportId:evidenceReport,version:evidenceView.report.version,revision:1},who);
 evidenceView=await view(evidenceReport,who);
 await mutate({action:'decide',reportId:evidenceReport,version:evidenceView.report.version,revision:1,stage:'manager',decision:'changes_requested',reason:'Check fixture values.'},who);
 await mutate({action:'revise',reportId:evidenceReport,version:(await view(evidenceReport,recipient)).report.version},recipient);
 await mutate({action:'remove_line',reportId:evidenceReport,version:(await view(evidenceReport,recipient)).report.version,lineId:evidenceLine},recipient);
 const revision=async ()=>(await query<{snapshot:{receipts:{id:string}[]};sha256:string}>(
   'SELECT snapshot,sha256 FROM report_revisions WHERE company_id=$1 AND report_id=$2',[second,evidenceReport],
 )).rows[0];
 const frozen=await revision();
 assert.ok(frozen.snapshot.receipts.some((receipt:{id:string})=>receipt.id===evidence.id));
 const recipientReport=await create(recipient);
 const recipientCurrency=(await view(recipientReport,recipient)).report.currency;
 const recipientLine=(await add(recipientReport,{...fields,categoryId:evidenceCategory,currency:recipientCurrency,amount:'2.00'},recipient)).lines[0].id;
 const line = first.lines[0].id;
 const pdf = await PDFDocument.create();
 pdf.addPage();
 const pdfBytes = Buffer.from(await pdf.save());
 const loadPdf = PDFDocument.load.bind(PDFDocument);
 const bothDecoding = Promise.withResolvers<void>(), finishDecoding = Promise.withResolvers<void>();
 let holdDecodes = false, held = 0;
 const decode = context.mock.method(PDFDocument,'load',async (...args:Parameters<typeof PDFDocument.load>)=>{
   if (holdDecodes && held < 2) {
     if (++held === 2) bothDecoding.resolve();
     await finishDecoding.promise;
   }
   return loadPdf(...args);
 });
 const uploadPdf = (id:string,lineId:string,uploader:string,headers:Record<string,string>={}) =>
   uploadBytes(id,lineId,pdfBytes,'application/pdf','admission.pdf',uploader,headers);
 const stale = await result(await uploadPdf(report,line,who,{'x-claim-version':String(first.report.version-1)}),409);
 assert.equal(stale.error,'Report changed. Reload before saving.');
 assert.equal(decode.mock.callCount(),0);
 const usage = async () => (await query<{ receipts: number; bytes: number; jobs: number }>(`
   SELECT count(*)::int AS receipts, coalesce(sum(octet_length(original)),0)::int AS bytes,
          (SELECT count(*)::int FROM receipt_jobs WHERE company_id=$1) AS jobs
   FROM receipts WHERE company_id=$1
 `, [second])).rows[0];
 const fixtureLimit = async (rows: { line: string; size: number }[], target: 'expense' | 'company' | 'member') => {
  const ids = (await query<{id:string}>(`
    WITH fixture AS MATERIALIZED (
      SELECT line_id, size, $4::bytea || decode(repeat('00', size-octet_length($4::bytea)), 'hex') AS bytes
      FROM unnest($2::uuid[], $3::int[]) AS rows(line_id, size)
    )
    INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
    SELECT gen_random_uuid(),$1,line_id,'quota-fixture.png','image/png',size,encode(sha256(bytes),'hex'),bytes,$5
    FROM fixture RETURNING id
  `, [second, rows.map(row=>row.line), rows.map(row=>row.size), bytes, people[who].userId])).rows.map(row=>row.id);
  try {
   const before = await usage();
   assert.ok(before.receipts < 1_000);
   const denied = await result(await uploadPdf(report,line,who),413);
   assert.equal(denied.error, target === 'member'
     ? 'You have reached your receipt storage limit.'
     : `This ${target} has reached its receipt storage limit.`);
   assert.deepEqual(await usage(),before);
   assert.equal(decode.mock.callCount(),0);
  } finally {
   await query('DELETE FROM receipts WHERE company_id=$1 AND id=ANY($2::uuid[])',[second,ids]);
  }
 };
 await fixtureLimit(Array.from({length:10},()=>({line,size:bytes.length})),'expense');
 await fixtureLimit([10_000_000,10_000_000,9_999_999].map(size=>({line,size})),'expense');

 const companyLines = [retainedLine];
 for(let index=0;index<3;index++) {
  const sibling = await add(await create(who),fields,who);
  companyLines.push(sibling.lines[0].id);
 }
 await fixtureLimit(Array.from({length:5},(_,index)=>({line:companyLines[Math.floor(index/3)],size:10_000_000})),'member');
 const companyRows: {line:string;size:number}[] = [];
 let remaining = 100_000_000 - (await usage()).bytes;
 while(remaining > 0) {
  const size = Math.min(10_000_000,remaining);
  companyRows.push({line:companyLines[Math.floor(companyRows.length/3)],size});
  remaining-=size;
 }
 await fixtureLimit(companyRows,'company');

 const memberFixture = await query<{id:string}>(`
   INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
   SELECT gen_random_uuid(),$1,$2,'member-quota.png','image/png',$3,$4,$5,$6
   FROM generate_series(1,500-(SELECT count(*)::int FROM receipts WHERE company_id=$1 AND uploaded_by=$6))
   RETURNING id
 `, [second,evidenceLine,bytes.length,hash,bytes,people[recipient].userId]);
 try {
   const denied = await result(await uploadPdf(recipientReport,recipientLine,recipient),413);
   assert.equal(denied.error,'You have reached your receipt storage limit.');
   assert.equal(decode.mock.callCount(),0);
   // The previously submitted original still counts, and a different member can attach a receipt.
   assert.deepEqual(await revision(),frozen);
   const {rows:[quota]}=await query<{count:number}>(
     'SELECT count(*)::int AS count FROM receipts WHERE company_id=$1 AND uploaded_by=$2',[second,people[recipient].userId]);
   assert.equal(quota.count,500);
   await result(await uploadBytes(report,line,bytes,'image/png','other-member.png',who),201);
 } finally {
   await query('DELETE FROM receipts WHERE company_id=$1 AND id=ANY($2::uuid[])',[second,memberFixture.rows.map(row=>row.id)]);
 }

 await query(`
   INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
   SELECT gen_random_uuid(),$1,$2,'retained.png','image/png',$3,$4,$5,
     ($6::text[])[1 + (i % 3)]
   FROM generate_series(1, 999 - (SELECT count(*)::int FROM receipts WHERE company_id=$1)) i
 `, [second, retainedLine, bytes.length, hash, bytes, [who,recipient,'foreignQuota'].map(key=>people[key].userId)]);
 const before = await usage();
 assert.equal(before.receipts, 999);
 const uploaderCounts = (await query<{count:number}>(
  'SELECT count(*)::int AS count FROM receipts WHERE company_id=$1 AND uploaded_by=ANY($2::text[]) GROUP BY uploaded_by',
  [second,[people[who].userId,people[recipient].userId]],
 )).rows;
 assert.equal(uploaderCounts.length,2);
 assert.ok(uploaderCounts.every(({count})=>count<499));
 const recipientRaceReport=await create(recipient);
 const recipientRaceLine=(await add(recipientRaceReport,{...fields,currency:recipientCurrency},recipient)).lines[0].id;
 // Both requests pass preflight while there is room for only one original.
 holdDecodes = true;
 const pending = [uploadPdf(report,line,who),uploadPdf(recipientRaceReport,recipientRaceLine,recipient)];
 try {
  await Promise.race([bothDecoding.promise,...pending.map(async response=>
    assert.fail(`Upload returned ${(await response).status} before both decodes started`))]);
  const busy = await result(await uploadPdf(recipientReport,recipientLine,recipient),503);
  assert.equal(busy.error,'Receipt processing is busy. Try again shortly.');
  assert.equal(decode.mock.callCount(),2);
  assert.deepEqual(await usage(),before);
 } finally {
  finishDecoding.resolve();
  await Promise.allSettled(pending);
 }
 const uploads = await Promise.all(pending);
 assert.deepEqual(uploads.map(response => response.status).sort(), [201, 413]);
 const blockedUpload = uploads.find(response=>response.status===413)!;
 assert.equal((await blockedUpload.json()).error,'This company has reached its receipt storage limit.');
 const full = { receipts: 1000, bytes: before.bytes + pdfBytes.length, jobs: before.jobs + 1 };
 assert.deepEqual(await usage(), full);
 await result(await uploadBytes(report, first.lines[0].id, bytes, 'image/png', 'next.png', who), 413);
 assert.deepEqual(await usage(), full);
 await result(await uploadPdf(recipientReport,recipientLine,recipient),413);
 assert.equal(decode.mock.callCount(),2);
 const reclaimedAction={action:'reclaimDraftReceipts',confirm:true};
 assert.equal((await settingsPOST(request('/api/settings',recipient,reclaimedAction))).status,403);
 assert.equal((await settingsPOST(request('/api/settings',who,{action:'reclaimDraftReceipts'}))).status,400);
 const otherCompanyReceipts=async ()=>(await query('SELECT count(*)::int AS count FROM receipts WHERE company_id=$1',[company])).rows[0].count;
 const otherBefore=await otherCompanyReceipts();
 const removed=(await result(await settingsPOST(request('/api/settings',who,reclaimedAction)))).reclaimed;
 assert.ok(removed.receipts>0&&removed.bytes>0);
 assert.equal((await usage()).receipts,full.receipts-removed.receipts);
 assert.equal(await otherCompanyReceipts(),otherBefore);
 assert.deepEqual(await revision(),frozen);
 assert.deepEqual((await query('SELECT original FROM receipts WHERE company_id=$1 AND id=$2',[second,evidence.id])).rows[0].original,evidenceBytes);
 assert.equal((await query('SELECT id FROM receipt_jobs WHERE company_id=$1 AND receipt_id=$2',[second,evidence.id])).rowCount,1);
 assert.equal((await query("SELECT count(*)::int AS count FROM foundation_audit WHERE company_id=$1 AND actor_id=$2 AND action='receipt.reclaimed'",[second,people[who].userId])).rows[0].count,removed.receipts);
 assert.deepEqual((await result(await settingsPOST(request('/api/settings',who,reclaimedAction)))).reclaimed,{receipts:0,bytes:0});
 const separateBytes=await sharp({create:{width:4,height:4,channels:3,background:'beige'}}).png().toBuffer();
 const separateReceipt=await result(await uploadBytes(recipientReport,recipientLine,separateBytes,'image/png','recovered.png',recipient),201);
 const readyRecipient=await view(recipientReport,recipient);
 assert.deepEqual(readyRecipient.exceptions.filter((flag:{severity:string})=>flag.severity==='block').map((flag:{message:string})=>flag.message),[]);
 await mutate({action:'submit',reportId:recipientReport,version:readyRecipient.report.version},recipient);
 await mutate({action:'withdraw',reportId:recipientReport,version:(await view(recipientReport,recipient)).report.version},recipient);
 const sameLineDuplicate=await result(await uploadBytes(recipientReport,recipientLine,separateBytes,'image/png','same-line-duplicate.png',recipient),201);
 const recipientRevision=(await query<{snapshot:{receipts:{id:string}[]}}>(
   'SELECT snapshot FROM report_revisions WHERE company_id=$1 AND report_id=$2 AND revision=1',[second,recipientReport],
 )).rows[0];
 assert.deepEqual(recipientRevision.snapshot.receipts.map(receipt=>receipt.id),[separateReceipt.id]);

 const draft=(await add(evidenceReport,{...fields,categoryId:evidenceCategory,amount:'4.00'},recipient));
 const occupiedLine=draft.lines[0].id;
 const provenanceBytes=await sharp({create:{width:4,height:5,channels:3,background:'tomato'}}).png().toBuffer();
 const provenance=await result(await uploadBytes(evidenceReport,occupiedLine,provenanceBytes,'image/png','amount-evidence.png',recipient),201);
 await query(`INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values,source,receipt_id,field,confidence,state)
   VALUES($1,$2,$3,$4,$5::jsonb,'ocr',$6,'amount',95,'ok')`,
   [randomUUID(),second,occupiedLine,people[recipient].userId,JSON.stringify({value:'4.00'}),provenance.id]);
 const activeReport=await create(who);
 const activeLine=(await add(activeReport,{...fields,categoryId:evidenceCategory},who)).lines[0].id;
 const duplicateBytes=await sharp({create:{width:3,height:3,channels:3,background:'royalblue'}}).png().toBuffer();
 const duplicate=await result(await uploadBytes(evidenceReport,occupiedLine,duplicateBytes,'image/png','inactive-duplicate.png',recipient),201);
 await result(await uploadBytes(activeReport,activeLine,duplicateBytes,'image/png','active-duplicate.png',who),201);
 const unusedBytes=await sharp({create:{width:3,height:3,channels:3,background:'indigo'}}).png().toBuffer();
 const unusedReceipts=await query<{id:string}>(`INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
   SELECT gen_random_uuid(),$1,$2,'unused-draft.png','image/png',octet_length(bytes),encode(sha256(bytes),'hex'),bytes,$4
   FROM generate_series(1,1000-(SELECT count(*)::int FROM receipts WHERE company_id=$1)) i
   CROSS JOIN LATERAL (SELECT $3::bytea || int4send(i) AS bytes) fixture
   RETURNING id`,
   [second,occupiedLine,unusedBytes,people[recipient].userId]);
 const releaseInactive={...reclaimedAction,reportId:evidenceReport};
 const beforeInactive=(await usage()).receipts;
 assert.equal(beforeInactive,1000);
 assert.equal((await settingsPOST(request('/api/settings',who,releaseInactive))).status,404);
 await result(await settingsPOST(request('/api/settings',who,{action:'member',id:people[recipient].id,role:'finance',active:false,version:1})));
 const listed=await result(await settingsGET(request('/api/settings',who)));
 assert.ok(listed.inactiveDrafts.some((item:{id:string})=>item.id===evidenceReport));
 assert.ok(!listed.inactiveDrafts.some((item:{id:string})=>item.id===recipientReport));
 await result(await uploadBytes(report,first.lines[0].id,bytes,'image/png','before-inactive-reclaim.png',who),413);
 const released=(await result(await settingsPOST(request('/api/settings',who,releaseInactive)))).reclaimed;
 assert.ok(released.receipts>0);
 assert.ok(unusedReceipts.rows.length>0);
 assert.equal((await query('SELECT id FROM receipts WHERE id=ANY($1::uuid[])',[unusedReceipts.rows.map(row=>row.id)])).rowCount,0);
 const sameLineCleanup=await settingsPOST(request('/api/settings',who,{...reclaimedAction,reportId:recipientReport}));
 assert.deepEqual((await result(sameLineCleanup)).reclaimed,{receipts:0,bytes:0});
 assert.equal((await query('SELECT id FROM receipts WHERE id=$1',[sameLineDuplicate.id])).rowCount,1);
 await result(await settingsPOST(request('/api/settings',who,{action:'member',id:people[recipient].id,role:'finance',active:true,version:2})));
 const afterCleanup=await view(recipientReport,recipient);
 assert.ok(afterCleanup.exceptions.some((flag:{type:string})=>flag.type==='identical_receipt'));
 const sameLineDenied=await mutate({action:'submit',reportId:recipientReport,version:afterCleanup.report.version},recipient,409);
 assert.match(sameLineDenied.error,/blocking review flags/);
 assert.equal((await usage()).receipts,beforeInactive-released.receipts);
 assert.deepEqual(await revision(),frozen);
 assert.equal((await query('SELECT id FROM receipts WHERE company_id=$1 AND id=ANY($2::uuid[])',[second,[evidence.id,separateReceipt.id]])).rowCount,2);
 assert.deepEqual((await query('SELECT original FROM receipts WHERE company_id=$1 AND id=$2',[second,provenance.id])).rows[0].original,provenanceBytes);
 assert.equal((await query('SELECT id FROM receipt_jobs WHERE company_id=$1 AND receipt_id=$2',[second,provenance.id])).rowCount,1);
 assert.equal((await query('SELECT id FROM receipts WHERE company_id=$1 AND id=$2',[second,duplicate.id])).rowCount,1);
 const active=await view(activeReport,who);
 assert.deepEqual(active.exceptions.filter((exception:{severity:string})=>exception.severity==='block')
   .map((exception:{type:string})=>exception.type),['identical_receipt']);
 const reviewer=randomUUID();
 await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'admin')",[reviewer,second,people.manager.userId]);
 try {
   const denied=await mutate({action:'submit',reportId:activeReport,version:active.report.version},who,409);
   assert.match(denied.error,/blocking review flags/);
 } finally {
   await query('DELETE FROM memberships WHERE company_id=$1 AND id=$2',[second,reviewer]);
 }
 assert.equal((await query("SELECT count(*)::int AS count FROM foundation_audit WHERE company_id=$1 AND actor_id=$2 AND action='receipt.reclaimed'",[second,people[who].userId])).rows[0].count,removed.receipts+released.receipts);
 await result(await uploadBytes(report,first.lines[0].id,bytes,'image/png','after-inactive-reclaim.png',who),201);
});

test('an operator can increase receipt capacity without removing frozen evidence',async()=>{
 const tenant=randomUUID(),employee=randomUUID(),administrator=randomUUID(),expenseCategory=randomUUID();
 people.quotaOwner={...people.owner,company:tenant,id:employee};
 await query("INSERT INTO companies(id,name,currency) VALUES($1,'Frozen quota fixture','EUR')",[tenant]);
 await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,1000)',[tenant]);
 await query("INSERT INTO categories(id,company_id,name) VALUES($1,$2,'Frozen fixture')",[expenseCategory,tenant]);
 await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'employee'),($4,$2,$5,'admin')",
  [employee,tenant,people.owner.userId,administrator,people.admin.userId]);
 const who='quotaOwner';
 const original=await sharp({create:{width:2,height:2,channels:3,background:'darkgreen'}}).png().toBuffer();
 const historical=await create(who);
 const fields={amount:'2.00',categoryId:expenseCategory,costCenterId:'',currency:'EUR'};
 const originalLine=(await add(historical,fields,who)).lines[0].id;
 const receipt=await result(await uploadBytes(historical,originalLine,original,'image/png','historical.png',who),201);
 await mutate({action:'submit',reportId:historical,version:(await view(historical,who)).report.version},who);
 // Seed a full history from the operator's previous allocation without issuing 499 upload requests.
 const extras=(await query<{id:string}>(`
   INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
   SELECT gen_random_uuid(),$1,$2,'previous.png','image/png',$3,$4,$5,$6 FROM generate_series(1,499)
   RETURNING id
 `,[tenant,originalLine,original.length,receipt.sha256,original,people.owner.userId])).rows;
 const revision=async ()=>(await query<{snapshot:{receipts:{id:string}[]};sha256:string}>(
  'SELECT snapshot,sha256 FROM report_revisions WHERE company_id=$1 AND report_id=$2 ORDER BY revision DESC LIMIT 1',[tenant,historical],
 )).rows[0];
 const {snapshot}=await revision();
 snapshot.receipts.push(...extras);
 await query(`
   INSERT INTO report_revisions(id,company_id,report_id,revision,snapshot,sha256,created_by,supersedes_id)
   SELECT gen_random_uuid(),company_id,report_id,revision+1,$3,$4,created_by,id
   FROM report_revisions WHERE company_id=$1 AND report_id=$2 AND revision=1
 `,[tenant,historical,JSON.stringify(snapshot),createHash('sha256').update(stableJson(snapshot)).digest('hex')]);
 const frozen=await revision();
 assert.equal(frozen.snapshot.receipts.length,500);
 const draft=await create(who);
 const draftLine=(await add(draft,fields,who)).lines[0].id;
 const setting='CLAIM_RECEIPT_CAPACITY_MULTIPLIER',prior=process.env[setting];
 try {
  delete process.env[setting];
  const denied=await result(await uploadBytes(draft,draftLine,original,'image/png','quota-full.png',who),413);
  assert.equal(denied.error,'You have reached your receipt storage limit.');
  process.env[setting]='2';
  await result(await uploadBytes(draft,draftLine,original,'image/png','expanded.png',who),201);
  assert.deepEqual(await revision(),frozen);
  assert.deepEqual((await query('SELECT original FROM receipts WHERE id=$1',[receipt.id])).rows[0].original,original);
  const padded=Buffer.alloc(8*1024*1024);
  const oversized=(await query<{id:string}>(`INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
    SELECT gen_random_uuid(),$1,$2,'oversized-fixture.png','image/png',$3,$4,$5,$6 FROM generate_series(1,7) RETURNING id`,
    [tenant,draftLine,padded.length,createHash('sha256').update(padded).digest('hex'),padded,people[who].userId])).rows;
  try {
    const rejected=await result(await backupGET(request('/api/recovery','admin',undefined,{'x-claim-company':tenant})),413);
    assert.match(rejected.error,/managed database backup service/);
  } finally {
    await query('DELETE FROM receipts WHERE company_id=$1 AND id=ANY($2::uuid[])',[tenant,oversized.map(row=>row.id)]);
  }
 }finally{
  if(prior===undefined)delete process.env[setting];
  else process.env[setting]=prior;
 }
});

test('reusable synthetic 200-person seed keeps real report workflows, totals, backup and tenant isolation bounded',async context=>{
 const configuredDatabase=process.env.DATABASE_URL;try{process.env.DATABASE_URL='postgresql://example.invalid/not_safe';await assert.rejects(seedSyntheticCompany(),/Refusing synthetic seed/);}finally{if(configuredDatabase===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=configuredDatabase;}const synthetic=await seedSyntheticCompany(),scaleCompany=synthetic.company,reportIds=synthetic.reportIds,scaleAdmin=synthetic.actors[0],scaleManager=synthetic.actors[1],scaleFinance=synthetic.actors[9];await query('INSERT INTO report_comments(id,company_id,report_id,author_id,body) VALUES($1,$2,$3,$4,$5)',[randomUUID(),scaleCompany,reportIds[1],scaleManager.id,'Synthetic manager review comment.']);
 for(const [key,actor] of [['syntheticAdmin',scaleAdmin],['syntheticManager',scaleManager],['syntheticFinance',scaleFinance],['syntheticFinancePeer',synthetic.actors[10]]] as const)people[key]={id:actor.id,userId:actor.userId,cookie:actor.cookie,company:scaleCompany};
 assert.equal(Number((await query('SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND active',[scaleCompany])).rows[0].n),200);assert.equal(Number((await query("SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND active AND role='finance'",[scaleCompany])).rows[0].n),2);assert.equal(Number((await query("SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND active AND role='manager'",[scaleCompany])).rows[0].n),8);assert.equal(Number((await query('SELECT count(*)::int AS n FROM teams WHERE company_id=$1 AND active',[scaleCompany])).rows[0].n),8);
 const otherCompany=randomUUID(),foreignMember=randomUUID(),foreignReport=randomUUID();await query("INSERT INTO companies(id,name,currency) VALUES($1,$2,'EUR')",[otherCompany,'Synthetic second company']);await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,1000)',[otherCompany]);await query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'admin')",[foreignMember,otherCompany,people.foreignAdmin.userId]);await query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency) VALUES($1,$2,$3,$4,'EUR')",[foreignReport,otherCompany,foreignMember,'SECOND-COMPANY-PRIVATE-MARKER']);
 const base=(who:string,page:number)=>request(`/api/claims?page=${page}&size=25`,who,undefined,{'x-claim-company':scaleCompany});const pageStarted=performance.now();
 const [page0,page1,page7]=await Promise.all([0,1,6].map(page=>GET(base('syntheticAdmin',page)).then(result)));const seen=(await query<{id:string}>("SELECT id FROM expense_reports WHERE company_id=$1 AND (state<>'draft' OR owner_id=$2)",[scaleCompany,scaleAdmin.id])).rows.map(row=>row.id);assert.ok(seen.length<200,'the drafts of others stay private');assert.equal(page0.count,seen.length);assert.equal(page0.pages,Math.ceil(seen.length/25));assert.equal(page0.reports.length,25);assert.equal(page1.reports.length,25);assert.equal(page7.reports.length,25);assert.equal(new Set([...page0.reports,...page1.reports,...page7.reports].map((r:{id:string})=>r.id)).size,75);const pageMs=performance.now()-pageStarted;assert.ok(pageMs<30000,`synthetic page requests took ${pageMs.toFixed(1)} ms`);
 const allIds:string[]=[];for(let page=0;page<page0.pages;page++){const list=await result(await GET(base('syntheticAdmin',page)));allIds.push(...list.reports.map((r:{id:string})=>r.id));}assert.equal(allIds.length,seen.length);assert.deepEqual([...allIds].sort(),seen.sort());
 const history=Number((await query('SELECT count(*)::int AS n FROM report_revisions WHERE company_id=$1',[scaleCompany])).rows[0].n);assert.equal(history,175);assert.equal(Number((await query("SELECT count(*)::int AS n FROM foundation_audit WHERE company_id=$1 AND action='report.submitted'",[scaleCompany])).rows[0].n),175);const lineRange=(await query<{min:number;max:number}>('SELECT min(n)::int AS min,max(n)::int AS max FROM (SELECT count(*) n FROM expense_lines WHERE company_id=$1 AND removed_at IS NULL GROUP BY report_id) line_counts',[scaleCompany])).rows[0];assert.ok(lineRange.min>=2&&lineRange.max<=5);assert.equal(Number((await query('SELECT count(*)::int AS n FROM receipts WHERE company_id=$1',[scaleCompany])).rows[0].n),200);assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_comments WHERE company_id=$1',[scaleCompany])).rows[0].n),1);
 const [managerQueue,financeQueue]=await Promise.all([GET(request('/api/claims?page=0&size=100&queue=mine','syntheticManager',undefined,{'x-claim-company':scaleCompany})),GET(request('/api/claims?page=0&size=100&queue=mine','syntheticFinance',undefined,{'x-claim-company':scaleCompany}))]);const managerBody=await result(managerQueue),financeBody=await result(financeQueue);assert.ok(managerBody.reports.length>0);assert.ok(financeBody.reports.length>0);assert.ok(managerBody.reports.every((r:{id:string})=>reportIds.includes(r.id)));assert.ok(financeBody.reports.every((r:{id:string})=>reportIds.includes(r.id)));
 const totalsBody=await result(await GET(request('/api/claims?page=0&size=100','syntheticAdmin',undefined,{'x-claim-company':scaleCompany}))),actualTotals=(await query<{state:string;total_minor:string}>('SELECT r.state,COALESCE(sum(l.company_minor),0)::text AS total_minor FROM expense_reports r LEFT JOIN expense_lines l ON l.company_id=r.company_id AND l.report_id=r.id AND l.removed_at IS NULL WHERE r.company_id=$1 AND r.id=ANY($2::uuid[]) GROUP BY r.state ORDER BY r.state',[scaleCompany,seen])).rows;for(const expected of actualTotals)assert.equal(totalsBody.statusTotals.find((entry:{state:string})=>entry.state===expected.state)?.total_minor,expected.total_minor,`status total for ${expected.state}`);
 const adminPrivate=await result(await GET(request('/api/claims?page=0&size=100&q=SECOND-COMPANY-PRIVATE-MARKER','syntheticAdmin',undefined,{'x-claim-company':scaleCompany})));assert.equal(adminPrivate.count,0);const foreignStatus=(await GET(request('/api/claims?page=0','foreignAdmin',undefined,{'x-claim-company':scaleCompany}))).status;assert.equal(foreignStatus,403);
 const smallPng=await sharp({create:{width:4,height:4,channels:3,background:'white'}}).png().toBuffer();
 const originals=Array.from({length:2400},(_,index)=>Buffer.concat([smallPng,Buffer.from(String(index))]));
 const hashes=originals.map(original=>createHash('sha256').update(original).digest('hex'));
 await query(`WITH sample_lines AS (
   SELECT receipt.line_id,receipt.uploaded_by,row_number() OVER (ORDER BY receipt.id) AS ordinal,
     count(*) OVER () AS size
   FROM receipts receipt JOIN expense_lines line ON line.company_id=receipt.company_id AND line.id=receipt.line_id
   WHERE receipt.company_id=$1 AND line.report_id<>$4
 )
 INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by)
 SELECT gen_random_uuid(),$1,line.line_id,'small-fixture-'||fixture.ordinal||'.png','image/png',
   octet_length(fixture.original),fixture.sha256,fixture.original,line.uploaded_by
 FROM unnest($2::bytea[],$3::text[]) WITH ORDINALITY AS fixture(original,sha256,ordinal)
 JOIN sample_lines line ON line.ordinal=1+(fixture.ordinal-1)%line.size`,
 [scaleCompany,originals,hashes,reportIds[0]]);
 const {rows:[staleLine]}=await query<{id:string}>('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2 LIMIT 1',
   [scaleCompany,reportIds[0]]);
 const staleDecision=randomUUID();
 await query(`INSERT INTO expense_exception_decisions(id,company_id,line_id,type,evidence,reason,actor_id)
   VALUES($1,$2,$3,'missing_receipt',$4,'Fictional superseded evidence',$5)`,
 [staleDecision,scaleCompany,staleLine.id,'0'.repeat(64),scaleAdmin.id]);
 const {rows:[sourceLine]}=await query(`SELECT * FROM expense_lines WHERE company_id=$1 AND report_id=$2
   AND removed_at IS NULL AND normalized_merchant<>'' AND expense_date IS NOT NULL AND company_minor IS NOT NULL ORDER BY id LIMIT 1`,[scaleCompany,reportIds[0]]);
 assert.ok(sourceLine);
 await query(`INSERT INTO expense_lines (id,company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,
    original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,entered_by)
   SELECT gen_random_uuid(),company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,
    original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,entered_by
   FROM expense_lines CROSS JOIN generate_series(1,140) WHERE id=$1`,[sourceLine.id]);
 const {rows:matchIds}=await query(`SELECT l.id FROM expense_lines l JOIN expense_reports r ON r.company_id=l.company_id AND r.id=l.report_id
   WHERE l.company_id=$1 AND l.id<>$2 AND l.normalized_merchant=$3 AND l.expense_date=$4 AND l.company_minor=$5
     AND r.owner_id=(SELECT owner_id FROM expense_reports WHERE company_id=$1 AND id=$6) AND l.removed_at IS NULL ORDER BY l.id`,
   [scaleCompany,sourceLine.id,sourceLine.normalized_merchant,sourceLine.expense_date,sourceLine.company_minor,reportIds[0]]);
 assert.ok(matchIds.length>128);
 const {rows:receiptEvidence}=await query('SELECT id,sha256 FROM receipts WHERE company_id=$1 AND line_id=$2 ORDER BY created_at',[scaleCompany,sourceLine.id]);
 const {rows:[policy]}=await query('SELECT receipt_threshold_minor,version FROM company_policy WHERE company_id=$1',[scaleCompany]);
 const decisionId=randomUUID(),reason='Fictional finance confirmation for a repeated expense';
 const evidence=createHash('sha256').update(JSON.stringify({
   line:sourceLine,receipts:receiptEvidence.map(row=>[row.id,row.sha256]),policy,details:matchIds,
 })).digest('hex');
 await query(`INSERT INTO expense_exception_decisions(id,company_id,line_id,type,evidence,reason,actor_id)
   VALUES($1,$2,$3,'possible_duplicate',$4,$5,$6)`,[decisionId,scaleCompany,sourceLine.id,evidence,reason,scaleAdmin.id]);
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 let metadataFetches=0,statements=0;
 const byteFetches:number[]=[];
 const evidencePageSizes:number[]=[];
 const restoreEvidenceReports:string[]=[];
 let restoring=false;
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length)return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const query=client.query.bind(client);
   const release=client.release.bind(client);
   const delayed=context.mock.method(client,'query',async(text:unknown,...args:unknown[])=>{
    if(restoring){
     if(typeof text==='string'&&text.startsWith('SELECT * FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND removed_at IS NULL')){
      restoreEvidenceReports.push((args[0] as string[])[1]);
     }
     return Reflect.apply(query,undefined,[text,...args]);
    }
    if(typeof text==='string'&&text.endsWith('FROM backup_rows'))metadataFetches++;
    statements++;
    await delay(12);
    const result=await Reflect.apply(query,undefined,[text,...args]);
    if(typeof text==='string'&&text.endsWith('FROM claim_related_evidence'))evidencePageSizes.push(result.rows.length);
    if(typeof text==='string'&&text.startsWith('SELECT id,original FROM receipts')){
     byteFetches.push(result.rows.reduce((sum:number,row:{original:Buffer})=>sum+row.original.length,0));
    }
    return result;
   });
   context.mock.method(client,'release',(error?:Error|boolean)=>{
    delayed.mock.restore();
    release(error);
   });
   return client;
  });
 });
 const backupStarted=performance.now(),backupResponse=await backupGET(request('/api/recovery','syntheticAdmin',undefined,{'x-claim-company':scaleCompany})),backupBytes=Buffer.from(await backupResponse.arrayBuffer());
 assert.ok(metadataFetches>0&&metadataFetches<300,`expected bounded metadata fetches, saw ${metadataFetches}`);
 assert.ok(statements<600,`expected bounded backup statements, saw ${statements}`);
 assert.ok(byteFetches.length>1&&byteFetches.length<60);
 assert.ok(byteFetches.every(bytes=>bytes<=10_000_000));
 assert.ok(evidencePageSizes.includes(128)&&evidencePageSizes.every(size=>size<=128));
 assert.ok(!JSON.parse(backupBytes.toString('utf8')).currentDecisionIds.includes(staleDecision));
 assert.ok(JSON.parse(backupBytes.toString('utf8')).currentDecisionIds.includes(decisionId));
 assert.equal(backupResponse.status,200);assert.ok(backupBytes.length<64*1024*1024,`synthetic company backup was ${backupBytes.length} bytes`);const backupMs=performance.now()-backupStarted;assert.ok(backupMs<30000,`synthetic backup took ${backupMs.toFixed(1)} ms`);
 restoring=true;
 const backup=JSON.parse(backupBytes.toString('utf8')),restoreStarted=performance.now(),restored=await result(await restorePOST(request('/api/recovery','syntheticAdmin',backup,{'x-claim-company':scaleCompany}))),restoreMs=performance.now()-restoreStarted;
 connect.mock.restore();
 assert.ok(restored.companyId);assert.equal(Number((await query('SELECT count(*)::int AS n FROM expense_reports WHERE company_id=$1',[restored.companyId])).rows[0].n),200);assert.equal(Number((await query('SELECT count(*)::int AS n FROM receipts WHERE company_id=$1',[restored.companyId])).rows[0].n),2600);assert.equal(Number((await query('SELECT count(*)::int AS n FROM report_comments WHERE company_id=$1',[restored.companyId])).rows[0].n),1);
 const {rows:[restoredDecision]}=await query<{report_id:string}>(`SELECT line.report_id FROM expense_exception_decisions decision
   JOIN expense_lines line ON line.company_id=decision.company_id AND line.id=decision.line_id
   WHERE decision.company_id=$1 AND decision.reason=$2`,[restored.companyId,reason]);
 assert.deepEqual(restoreEvidenceReports,[restoredDecision.report_id]);
 await ask(restoredDecision.report_id);
 const restoredView=await result(await GET(request('/api/claims?id='+restoredDecision.report_id,'syntheticAdmin',undefined,{'x-claim-company':restored.companyId})));
 assert.ok(restoredView.exceptions.some((entry:{type:string;decision?:{reason:string}})=>entry.type==='possible_duplicate'&&entry.decision?.reason===reason));
 console.log(`Synthetic 200-person company: ${reportIds.length} reports; backup ${backupBytes.length} bytes in ${backupMs.toFixed(1)} ms; restore ${restoreMs.toFixed(1)} ms.`);
});

test('report comment pages preserve order, tombstones and report access',async()=>{
 const id=await create(),other=await create('peer');
 // Include equal timestamps and sub-millisecond differences across a page boundary.
 const {rows:fixtures}=await query<{id:string}>(`
  INSERT INTO report_comments(id,company_id,report_id,author_id,body,created_at,removed_at)
  SELECT (lpad(n::text,8,'0') || '-0000-4000-8000-' || right(replace($2::uuid::text,'-',''),12))::uuid,
    $1,$2,$3,'Synthetic note '||n,
    '2026-12-01T00:00:00.000001Z'::timestamptz+(CASE WHEN n=1 THEN interval '1 microsecond' ELSE interval '0' END),
    CASE WHEN n=2 THEN now() END
  FROM generate_series(1,52) AS fixture(n)
  RETURNING id`,
  [company,id,people.owner.id]);
 const ids=fixtures.map(({id})=>id).sort();
 const first=await view(id);
 assert.deepEqual(first.comments.map((item:{id:string})=>item.id),[...ids.slice(3),ids[0]]);
 assert.equal(first.olderCommentsBefore,ids[3]);
 const olderPath='/api/claims?'+new URLSearchParams({id,commentsBefore:first.olderCommentsBefore});
 const older=await result(await GET(request(olderPath)));
 assert.deepEqual(older.comments.map((item:{id:string})=>item.id),ids.slice(1,3));
 assert.equal(older.comments[0].body,null);
 assert.ok(older.comments[0].removed_at);
 assert.equal(older.olderCommentsBefore,null);
 assert.equal((await GET(request(olderPath,'peer'))).status,404);
 const otherPath='/api/claims?'+new URLSearchParams({id:other,commentsBefore:first.olderCommentsBefore});
 assert.deepEqual((await result(await GET(request(otherPath,'peer')))).comments,[]);
});

test('report comment and edit limits preserve stored rows and allow audited removal',async()=>{
 const id=await create();
 await query(`INSERT INTO report_comments(id,company_id,report_id,author_id,body,removed_at)
  SELECT gen_random_uuid(),$1,$2,$3,'Stored synthetic comment',CASE WHEN n=1 THEN now() END
  FROM generate_series(1,499) AS fixture(n)`,[company,id,people.owner.id]);
 const before=await view(id);
 const responses=await Promise.all(['First new note','Second new note'].map(body=>
  POST(request('/api/claims','owner',{action:'comment',reportId:id,body}))));
 assert.deepEqual(responses.map(response=>response.status).sort(),[201,409]);
 const {commentId}=await responses.find(response=>response.status===201)!.json();
 assert.match((await responses.find(response=>response.status===409)!.json()).error,/comment limit/);
 assert.equal((await view(id)).report.version,before.report.version);

 const commentRows=async()=>(await query(
  'SELECT id,body,removed_at FROM report_comments WHERE company_id=$1 AND report_id=$2 ORDER BY id',[company,id])).rows;
 const existing=await commentRows();
 assert.equal(existing.length,500);
 assert.equal(existing.filter(row=>row.body==='Stored synthetic comment').length,499);
 assert.equal(existing.filter(row=>row.removed_at!==null).length,1);
 await query(`INSERT INTO report_comment_history(id,company_id,report_id,comment_id,actor_id,action,body)
  SELECT gen_random_uuid(),$1,$2,$3,$4,'edited','Synthetic prior edit'
  FROM generate_series(1,999)`,[company,id,commentId,people.owner.id]);
 await mutate({action:'edit_comment',reportId:id,commentId,version:before.report.version,body:'Final permitted edit'});
 const atLimit=await commentRows(),version=(await view(id)).report.version;
 const edit={action:'edit_comment',reportId:id,commentId,version,body:'Edit beyond the report limit'};
 assert.match((await mutate(edit,'owner',409)).error,/history limit/);
 assert.deepEqual(await commentRows(),atLimit);
 assert.equal((await view(id)).report.version,version);
 const history=async()=>(await query<{action:string;n:number}>(`
  SELECT action,count(*)::int AS n FROM report_comment_history WHERE company_id=$1 AND report_id=$2
  GROUP BY action ORDER BY action`,[company,id])).rows;
 assert.deepEqual(await history(),[{action:'edited',n:1000}]);
 await mutate({action:'remove_comment',reportId:id,commentId,version});
 const tombstone=(await view(id)).comments.find((item:{id:string})=>item.id===commentId);
 assert.equal(tombstone.body,null);
 assert.ok(tombstone.removed_at);
 assert.equal(tombstone.edited,true);
 assert.deepEqual(await history(),[{action:'edited',n:1000},{action:'removed',n:1}]);
 assert.match((await mutate({action:'comment',reportId:id,body:'A removed comment still uses capacity'},'owner',409)).error,/comment limit/);
});

test('report submission and correction freeze revisions without querying the comment thread',async context=>{
 const id=await create();
 const draft=await add(id,{amount:'4.00'});
 await query(`INSERT INTO report_comments(id,company_id,report_id,author_id,body)
  SELECT gen_random_uuid(),$1,$2,$3,'Synthetic submission thread'
  FROM generate_series(1,51)`,[company,id,people.owner.id]);
 const pool=getPool(),realConnect=pool.connect.bind(pool);
 const observed:string[]=[];
 const connect=context.mock.method(pool,'connect',(...args:unknown[])=>{
  if(args.length)return Reflect.apply(realConnect,undefined,args);
  return realConnect().then(client=>{
   const realQuery=client.query.bind(client);
   const capture=context.mock.method(client,'query',(sql:unknown,...values:unknown[])=>{
    if(typeof sql==='string'&&/\breport_comments\b|\breport_comment_history\b/i.test(sql))observed.push(sql);
    return Reflect.apply(realQuery,undefined,[sql,...values]);
   });
   const release=client.release.bind(client);
   client.release=(error?:Error|boolean)=>{capture.mock.restore();release(error);};
   return client;
  });
 });
 try {
  const submitted=await mutate({action:'submit',reportId:id,version:draft.report.version});
  assert.equal(submitted.state,'submitted');
  // Use mutation responses and stored report versions so reads here do not load comments.
  const version=async()=>(await query('SELECT version FROM expense_reports WHERE id=$1',[id])).rows[0].version;
  await mutate({action:'start_review',reportId:id,version:await version(),revision:submitted.revision},'manager');
  await mutate({action:'decide',reportId:id,version:await version(),revision:submitted.revision,stage:'manager',decision:'approved'},'manager');
  await mutate({action:'decide',reportId:id,version:await version(),revision:submitted.revision,stage:'finance',decision:'approved'},'finance');
  const corrected=await mutate({action:'correct',reportId:id,version:await version()},'finance');
  assert.equal(corrected.state,'draft');
  const {rows:frozen}=await query<{snapshot:{lines:{id:string}[]}}>(
   'SELECT snapshot FROM report_revisions WHERE company_id=$1 AND report_id=$2 ORDER BY revision',[company,id]);
  assert.equal(frozen.length,2);
  for(const {snapshot} of frozen){
   assert.equal(snapshot.lines[0].id,draft.lines[0].id);
   assert.equal(Object.hasOwn(snapshot,'comments'),false);
  }
  assert.deepEqual(observed,[]);
 } finally {
  connect.mock.restore();
 }
});
