// Production-image acceptance against disposable PostgreSQL and real HTTPS.
// The capture-only override permits the identical browser recipe on a local build.
import assert from 'node:assert/strict';
import { execFile,spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtemp,readFile,writeFile,mkdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium,expect,request } from '@playwright/test';
import { Client } from 'pg';
import { companyId,people,reports } from './template-fixtures.mjs';
import { startAuthEmulator } from './test-native-auth.mjs';
import { startAwsFixture } from './test-native-aws.mjs';
import { freePort } from './test-server.mjs';
const exec=promisify(execFile);
async function json(response,status=200){assert.equal(response.status(),status,await response.text());return status>=400?undefined:response.json();}

async function verifyOpenReport(browser,origin,employee,admin,db){
 const [draft,,other]=reports;
 const companyMember=people[draft.owner].memberId;
 const open=(report)=>origin+'/claims?id='+report.id;
 const detailRequest=(url)=>url.origin===origin&&url.pathname==='/api/claims'&&url.searchParams.get('id')===draft.id;
 const listRequest=(url)=>url.origin===origin&&url.pathname==='/api/claims'&&url.searchParams.has('page')&&!url.searchParams.has('id');
 const mutation=(url)=>url.origin===origin&&url.pathname==='/api/claims'&&!url.search;
 const employeeState=await employee.storageState();
 const employeeBrowser=()=>browser.newContext({ignoreHTTPSErrors:true,storageState:employeeState});
 const context=await employeeBrowser();
 try{
  const page=await context.newPage();
  const title=page.getByLabel('Report title',{exact:true});
  const rename=page.getByRole('button',{name:'Rename report',exact:true});
  const comment=page.getByLabel('Add a comment',{exact:true});
  const heading=(name)=>page.getByRole('heading',{name,exact:true});
  const choose=async(name)=>{
   const filters=page.locator('details').filter({has:page.getByText('Reports and filters',{exact:true})});
   if(!await filters.evaluate(element=>element.open))await filters.locator('summary').click();
   await filters.getByRole('button',{name,exact:true}).click();
  };
  const assertDetail=(response)=>assert.equal(response.status(),200,'browser GET /api/claims detail');
  await page.goto(origin+'/claims');
  const createdTitle='Draft with an interrupted rename';
  await page.getByLabel('New report title',{exact:true}).fill(createdTitle);
  await page.getByRole('button',{name:'Create draft',exact:true}).click();
  await expect(heading(createdTitle)).toBeVisible();
  const saved=page.getByText('Saved.',{exact:true});
  const connectionError=page.getByText('Claim could not complete the request. Check your connection and try again.',{exact:true});
  await expect(saved).toBeVisible();
  await page.route(mutation,route=>route.abort('failed'),{times:1});
  const unsavedTitle='Unsaved rename after creation';
  await title.fill(unsavedTitle);
  await rename.click();
  await expect(connectionError).toBeVisible();
  await expect(saved).toHaveCount(0);

  const createdId=new URL(page.url()).searchParams.get('id');
  assert.ok(createdId);
  const createdDetail=(url)=>url.origin===origin&&url.pathname==='/api/claims'&&url.searchParams.get('id')===createdId;
  const policyMessage='Open this receipt or report from Claim.';
  const refreshError=page.getByText('Could not refresh this report. '+policyMessage,{exact:true});
  await page.route(createdDetail,route=>route.fulfill({status:403,json:{error:policyMessage}}),{times:1});
  await expect(refreshError).toBeVisible({timeout:12_000});
  await expect(heading(createdTitle)).toBeVisible();
  await expect(page.locator('.claim-report-list').getByRole('button',{name:createdTitle,exact:true,includeHidden:true})).toHaveCount(1);
  await expect(title).toHaveValue(unsavedTitle);
  assertDetail(await page.waitForResponse(response=>createdDetail(new URL(response.url()))));
  await expect(refreshError).toHaveCount(0);
  await expect(connectionError).toBeVisible();
  await expect(title).toHaveValue(unsavedTitle);
  await expect(saved).toHaveCount(0);

  await page.goto(open(draft));
  await expect(heading(draft.title)).toBeVisible();
  const firstTitle='Client workshop after save';
  await title.fill(firstTitle);
  await rename.click();
  await expect(heading(firstTitle)).toBeVisible();
  const nextPoll=await page.waitForResponse(response=>detailRequest(new URL(response.url()))&&response.request().method()==='GET');
  assertDetail(nextPoll);
  await expect(page.getByText('Saved.',{exact:true})).toBeVisible();

  await title.fill('Unsaved title through retry');
  await comment.fill('Unsaved comment through retry');
  const abortRead=route=>route.abort('timedout');
  await page.route(detailRequest,abortRead);
  await expect(page.getByText(/Could not refresh this report/)).toBeVisible({timeout:12_000});
  await expect(heading(firstTitle)).toBeVisible();
  await expect(title).toHaveValue('Unsaved title through retry');
  await expect(comment).toHaveValue('Unsaved comment through retry');
  await page.unroute(detailRequest,abortRead);
  const retryResponse=page.waitForResponse(response=>detailRequest(new URL(response.url())));
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  assertDetail(await retryResponse);
  await expect(page.getByText(/Could not refresh this report/)).toHaveCount(0);
  await expect(title).toHaveValue('Unsaved title through retry');
  await expect(comment).toHaveValue('Unsaved comment through retry');
  await expect(page.getByText('Saved.',{exact:true})).toBeVisible();

  // Delay the browser's original write so the return read sees the old version.
  let releaseWrite;
  const writeGate=new Promise(resolve=>{releaseWrite=resolve;});
  const holdWrite=async route=>{await writeGate;await route.continue();};
  const committedTitle='Client workshop after returning';
  await page.route(mutation,holdWrite,{times:1});
  try{
   await title.fill(committedTitle);
   await Promise.all([page.waitForRequest(request=>request.method()==='POST'&&mutation(new URL(request.url()))),rename.click()]);
   await choose(other.title);
   await expect(heading(other.title)).toBeVisible();
   await choose(firstTitle);
   await expect(heading(firstTitle)).toBeVisible();
   await expect(rename).toBeDisabled();
  }finally{releaseWrite();}
  await expect(heading(committedTitle)).toBeVisible();
  await expect(rename).toBeEnabled();
  await expect(page.getByText('Saved.',{exact:true})).toBeVisible();
  await title.fill(draft.title);
  await rename.click();
  await expect(heading(draft.title)).toBeVisible();

  // An action-specific 400 stays visible through a real, successful detail poll.
  await title.fill(' ');
  await rename.click();
  await expect(page.getByText(/Report title is required/)).toBeVisible();
  assertDetail(await page.waitForResponse(response=>detailRequest(new URL(response.url()))));
  await expect(page.getByText(/Report title is required/)).toBeVisible();

  // Deliver a late denial from the old report after the replacement is open.
  let releaseRead,readHeld=false;
  const readGate=new Promise(resolve=>{releaseRead=resolve;});
  await page.route(detailRequest,async route=>{
   readHeld=true;
   await readGate;
   await route.fulfill({status:404,json:{error:'Report not found.',access:'report'}});
  },{times:1});
  try{
   await expect.poll(()=>readHeld,{timeout:12_000}).toBe(true);
   await choose(other.title);
   await expect(heading(other.title)).toBeVisible();
   const late=page.waitForResponse(response=>detailRequest(new URL(response.url())));
   releaseRead();
   assert.equal((await late).status(),404);
   assertDetail(await page.waitForResponse(response=>new URL(response.url()).searchParams.get('id')===other.id));
   await expect(heading(other.title)).toBeVisible();
   await expect(page.getByText(/This report is missing/)).toHaveCount(0);
  }finally{releaseRead();}
 }finally{await context.close();}

 const denialContext=await employeeBrowser();
 let releaseStaleList,releaseNextList;
 const staleListGate=new Promise(resolve=>{releaseStaleList=resolve;});
 const nextListGate=new Promise(resolve=>{releaseNextList=resolve;});
 try{
  const page=await denialContext.newPage();
  const reportHeading=page.getByRole('heading',{name:draft.title,exact:true});
  const reportRow=page.locator('.claim-report-list').getByRole('button',{name:draft.title,exact:true,includeHidden:true});
  await page.goto(open(draft));
  await expect(reportHeading).toBeVisible();
  await expect(reportRow).toHaveCount(1);
  const authorizedList=await json(await employee.get('/api/claims?page=0&size=25'));
  assert.ok(authorizedList.reports.some(report=>report.id===draft.id));
  let listHeld=false;
  await page.route(listRequest,async route=>{
   listHeld=true;
   await staleListGate;
   await route.fulfill({json:authorizedList});
  },{times:1});
  await expect.poll(()=>listHeld,{timeout:12_000}).toBe(true);
  await db.query('UPDATE expense_reports SET owner_id=$1 WHERE id=$2',[people[4].memberId,draft.id]);
  try{
   const denied=await employee.post('/api/claims',{data:{action:'comment',reportId:draft.id,body:'Denied fixture'}});
   assert.equal(denied.status(),404);
   assert.equal((await denied.json()).access,'report');
   await expect(page.getByText(/This report is missing/)).toBeVisible({timeout:12_000});
   await expect(page.getByLabel('Report title',{exact:true})).toHaveCount(0);
   await expect(page.getByLabel('Add a comment',{exact:true})).toHaveCount(0);
   await expect(reportHeading).toHaveCount(0);
   await expect(reportRow).toHaveCount(0);
   // Hold the next poll so it cannot mask a row restored by the stale list.
   let nextListHeld=false;
   await page.route(listRequest,async route=>{
    nextListHeld=true;
    await nextListGate;
    await route.continue();
   },{times:1});
   const staleResponse=page.waitForResponse(response=>listRequest(new URL(response.url())));
   releaseStaleList();
   assert.equal((await staleResponse).status(),200);
   await expect.poll(()=>nextListHeld,{timeout:12_000}).toBe(true);
   await expect(reportRow).toHaveCount(0);
  }finally{await db.query('UPDATE expense_reports SET owner_id=$1 WHERE id=$2',[companyMember,draft.id]);}
  releaseNextList();
  await page.getByRole('link',{name:'Back to reports',exact:true}).click();
  await expect(page).toHaveURL(origin+'/claims');
  await expect(reportRow).toBeVisible({timeout:12_000});
  await reportRow.click();
  await expect(reportHeading).toBeVisible();
  await expect(page.getByLabel('Report title',{exact:true})).toBeVisible();
 }finally{
  releaseStaleList();
  releaseNextList();
  await denialContext.close();
 }

 const companyContext=await employeeBrowser();
 let releaseRecovery;
 const recoveryGate=new Promise(resolve=>{releaseRecovery=resolve;});
 try{
  const page=await companyContext.newPage();
  const title=page.getByLabel('Report title',{exact:true});
  const comment=page.getByLabel('Add a comment',{exact:true});
  const reportHeading=page.getByRole('heading',{name:draft.title,exact:true});
  const companyDenied=page.getByText(/You no longer have access to this company/);
  await page.goto(open(draft));
  await expect(title).toBeVisible();
  const documentStart=await page.evaluate(()=>performance.timeOrigin);
  let releaseWrite;
  const writeGate=new Promise(resolve=>{releaseWrite=resolve;});
  await page.route(mutation,async route=>{await writeGate;await route.continue();},{times:1});
  try{
   await comment.fill('Denied fixture');
   await Promise.all([
    page.waitForRequest(request=>request.method()==='POST'&&mutation(new URL(request.url()))),
    page.getByRole('button',{name:'Post comment',exact:true}).click(),
   ]);
   await db.query('UPDATE memberships SET active=false WHERE id=$1',[companyMember]);
   let recoveryHeld=false;
   try{
    await expect(companyDenied).toBeVisible({timeout:12_000});
    await expect(title).toHaveCount(0);
    await expect(comment).toHaveCount(0);
    await expect(reportHeading).toHaveCount(0);
    await expect(page.getByText('Create draft',{exact:true})).toHaveCount(0);
    const denied=page.waitForResponse(response=>response.request().method()==='POST'&&mutation(new URL(response.url())));
    releaseWrite();
    const response=await denied;
    assert.equal(response.status(),403);
    assert.equal((await response.json()).access,'company');

    // Keep the first recovery read behind a gate while the membership returns.
    await page.route(detailRequest,async route=>{
     recoveryHeld=true;
     await recoveryGate;
     await route.continue();
    },{times:1});
    await expect.poll(()=>recoveryHeld,{timeout:12_000}).toBe(true);
   }finally{await db.query('UPDATE memberships SET active=true WHERE id=$1',[companyMember]);}
   await expect(companyDenied).toBeVisible();
   await expect(reportHeading).toHaveCount(0);
   await expect(title).toHaveCount(0);
   await expect(comment).toHaveCount(0);
   const restored=page.waitForResponse(response=>detailRequest(new URL(response.url())));
   releaseRecovery();
   assert.equal((await restored).status(),200);
   await expect(companyDenied).toHaveCount(0);
   await expect(reportHeading).toBeVisible({timeout:12_000});
   await expect(title).toBeVisible();
   await expect(comment).toBeVisible();
   await expect(page).toHaveURL(open(draft));
   assert.equal(await page.evaluate(()=>performance.timeOrigin),documentStart,'company recovery keeps the same document');
  }finally{releaseWrite();}
 }finally{releaseRecovery();await companyContext.close();}

 const actionDenied=await admin.post('/api/claims',{data:{action:'title',reportId:draft.id,title:'Denied fixture'}});
 assert.equal(actionDenied.status(),403);
 assert.equal((await actionDenied.json()).access,undefined);

 const sessionContext=await employeeBrowser();
 try{
  const page=await sessionContext.newPage();
  await page.goto(open(draft));
  await page.getByLabel('Report title',{exact:true}).fill('Unsaved when session ends');
  await page.getByLabel('Add a comment',{exact:true}).fill('Unsaved when session ends');
  await sessionContext.clearCookies();
  const signIn=page.getByRole('link',{name:'Sign in again',exact:true});
  await expect(signIn).toBeVisible({timeout:12_000});
  const destination=new URL(await signIn.getAttribute('href'),origin);
  assert.equal(destination.pathname,'/sign-in');
  assert.equal(destination.searchParams.get('next'),'/claims?id='+draft.id);
  await expect(page.getByLabel('Report title',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('Add a comment',{exact:true})).toHaveCount(0);
 }finally{await sessionContext.close();}
 console.info('PASS: open-report feedback through polling and failed saves, request-policy errors, stale-list eviction, in-page company recovery, timed-out detail and retry, save after navigation, and independent 401/403/404 recovery.');
}
async function main(){
 const image=process.env.NEANDER_TEMPLATE_IMAGE,database=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,password=process.env.DEMO_PASSWORD;
 const capture=process.env.CLAIM_CAPTURE_DIRECTORY,localCapture=Boolean(capture&&process.env.CLAIM_CAPTURE_STANDALONE==='1');
 assert.ok((image||localCapture)&&database&&password&&process.env.BETTER_AUTH_SECRET);
 assert.ok(['127.0.0.1','localhost'].includes(new URL(database).hostname),'Use a disposable loopback database.');
 if(!localCapture)await exec('pnpm',['exec','playwright','install','--with-deps','chromium'],{timeout:300000,maxBuffer:4*1024*1024});
 const directory=await mkdtemp(join(tmpdir(),'claim-template-')),name='claim-template-'+randomUUID().slice(0,12),contexts=[];
 const db=new Client({connectionString:database});await db.connect();
 const hostPort=Number(new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN||'http://127.0.0.1:8080').port||8080);
 let port=localCapture?await freePort():hostPort,browser,proxy,identity,aws,local,config,started=false;
 async function ready(){if(!localCapture&&process.platform!=='linux')port=Number((await exec('docker',['port',name,'8080/tcp'])).stdout.trim().split(':').at(-1));for(let n=0;n<120;n++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)return;}catch{}if(local?.exitCode!=null)throw new Error('Claim standalone process exited.');await delay(500);}throw new Error('Claim did not become ready.');}
 async function seed(){await exec('pnpm',['db:seed:template'],{env:{...process.env,DATABASE_URL:database},timeout:120000});}
 function startLocal(){local=spawn(process.execPath,['.next/standalone/server.js'],{env:{...process.env,...config,NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:String(port)},stdio:'inherit'});}
 async function stopLocal(){if(local?.exitCode===null){const exited=once(local,'exit');local.kill('SIGTERM');await exited;}}
 try{
  const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{timeout:30000});
  // A transparent local TLS terminator preserves real secure-cookie behavior.
  proxy=https.createServer({key:await readFile(key),cert:await readFile(cert)},(incoming,outgoing)=>{const forwarded=http.request({hostname:'127.0.0.1',port,path:incoming.url,method:incoming.method,headers:incoming.headers},response=>{outgoing.writeHead(response.statusCode||502,response.headers);response.pipe(outgoing);});forwarded.on('error',()=>{if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end('Upstream unavailable');});incoming.pipe(forwarded);});
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve);});const origin=`https://127.0.0.1:${proxy.address().port}`;
  const runtimeDatabase=new URL(database);if(!localCapture&&process.platform==='darwin')runtimeDatabase.hostname='host.docker.internal';
  const bundle=join(directory,'environment');
  identity=await startAuthEmulator();
  aws=await startAwsFixture();
  config={...(localCapture?identity.environment:identity.containerEnvironment),...(localCapture?aws.environment:aws.containerEnvironment),DATABASE_URL:runtimeDatabase.href,BETTER_AUTH_URL:origin};for(const key of ['BETTER_AUTH_SECRET','EMAIL_OUTBOX_KEY','BACKUP_SIGNING_KEY','JOB_TICK_SECRET']){assert.ok(process.env[key]?.length>=32,'Supply generated '+key);config[key]=process.env[key];}
  await writeFile(bundle,Object.entries(config).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o644});
  const networking=process.platform==='linux'?['--network','host','--env',`PORT=${hostPort}`]:['--publish','127.0.0.1::8080'];
  if(localCapture)startLocal();
  else {
    await exec('docker',['run','--detach','--name',name,'--mount',`type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,...networking,image],{timeout:60000});started=true;
  }
  await ready();
  if(!localCapture)assert.equal((await exec('docker',['exec',name,'id','-u'])).stdout.trim(),'1000');
  async function client(company=true){const context=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true,extraHTTPHeaders:{origin,...(company?{'x-claim-company':companyId}:{})}});contexts.push(context);return context;}
  const hashes=(await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows;assert.equal(hashes.length,6);await seed();assert.deepEqual((await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows,hashes);
  const anonymous=await client();await json(await anonymous.get('/api/me'),401);
  const roles=new Map();
  for(const role of ['admin','manager','finance','employee']){
    const person=people.find(p=>p.role===role),context=await client();
    const login=await context.post('/api/auth/sign-in/email',{data:{email:person.email,password}});
    await json(login);
    const session=(await context.storageState()).cookies.find(cookie=>cookie.name==='claim-session');
    assert.ok(session?.httpOnly&&session.secure,'HTTPS sign-in must save the secure, HttpOnly Claim cookie');
    const identity=await json(await context.get('/api/me'));
    assert.equal(identity.companies[0].company_id,companyId);assert.equal(identity.companies[0].role,role);roles.set(role,context);
  }
  const migrated=(await db.query('SELECT id,user_id,provider_id,account_id,password FROM auth_account ORDER BY id')).rows;
  for(const role of roles.keys()){
    const person=people.find(p=>p.role===role);
    assert.ok(migrated.some(row=>row.user_id===person.id&&row.provider_id==='neander-identity'&&row.account_id===person.id));
    assert.equal(migrated.find(row=>row.user_id===person.id&&row.provider_id==='credential').password,null);
  }
  const admin=roles.get('admin'),employee=roles.get('employee'),finance=roles.get('finance');
  const [schedule]=aws.schedules.values();
  assert.equal(aws.schedules.size,1);assert.equal(schedule.ScheduleExpression,'rate(1 minute)');
  const callback=JSON.parse(schedule.Target.Input);
  const invitee=`image-fixture-${randomUUID()}@claim.example.invalid`;
  await json(await admin.post('/api/settings',{data:{action:'invite',email:invitee,role:'employee'}}));
  await json(await anonymous.post('/api/jobs/tick',{headers:{authorization:'Bearer '+callback.token},data:{}}));
  const invited=aws.inbox.find(mail=>mail.to.includes(invitee));
  assert.ok(invited?.text.includes(origin+'/invitation?token='));
  const listing=await json(await admin.get('/api/claims'));assert.equal(listing.count,6);assert.equal((await json(await admin.get('/api/settings'))).people.length,6);
  await json(await employee.post('/api/settings',{data:{action:'category',name:'Must fail'}}),403);
  await json(await admin.post('/api/settings',{headers:{origin:'https://other.apps.neander.ai'},data:{action:'category',name:'Must fail'}}),403);
  await json(await employee.get(`/api/claims?id=${reports[1].id}`),404);
  const detail=await json(await employee.get(`/api/claims?id=${reports[0].id}`));assert.equal(detail.lines.length,1);assert.equal(detail.exceptions.length,0);
  const receipt=await employee.get('/api/receipts/'+reports[0].receiptId);assert.equal(receipt.status(),200);const expected=(await db.query('SELECT sha256 FROM receipts WHERE id=$1',[reports[0].receiptId])).rows[0].sha256;assert.equal(createHash('sha256').update(await receipt.body()).digest('hex'),expected);
  // Exercise the shipped child-process OCR for a fictional image and PDF.
  await json(await anonymous.post('/api/jobs/tick',{data:{}}),401);
  await json(await anonymous.post('/api/jobs/tick',{headers:{authorization:'Bearer '+process.env.JOB_TICK_SECRET},data:{}}));
  await json(await anonymous.post('/api/jobs/tick',{headers:{authorization:'Bearer '+process.env.JOB_TICK_SECRET},data:{}}));
  const ocr=(await db.query('SELECT r.mime,j.status,j.result FROM receipt_jobs j JOIN receipts r ON r.id=j.receipt_id WHERE j.result IS NOT NULL')).rows;assert.ok(ocr.some(row=>row.mime==='image/png'&&row.result.amount?.value),'Image OCR must produce candidates');assert.ok(ocr.some(row=>row.mime==='application/pdf'&&row.result.amount?.value),'PDF OCR must produce candidates');
  browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1500,height:1000},ignoreHTTPSErrors:true,storageState:await admin.storageState()});const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/claims');await page.getByRole('heading',{name:'Your expenses, with the evidence',exact:true}).waitFor();await page.getByText('6 matching reports',{exact:true}).waitFor();
  if(capture){await mkdir(join(capture,'screenshots'),{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:join(capture,'thumbnail.png'),animations:'disabled',fullPage:true});}
  await page.goto(origin+'/claims?id='+reports[0].id);await page.getByRole('heading',{name:reports[0].title,exact:true}).waitFor();await page.getByRole('button',{name:'Download original',exact:true}).waitFor();if(capture){await page.getByRole('heading',{name:reports[0].title,exact:true}).evaluate(element=>element.scrollIntoView({block:'start'}));await page.evaluate(()=>window.scrollBy(0,-32));await page.screenshot({path:join(capture,'screenshots','receipt.png'),animations:'disabled'});}
  await page.goto(origin+'/claims?id='+reports[3].id);await page.getByRole('heading',{name:reports[3].title,exact:true}).waitFor();if(capture){await page.getByRole('heading',{name:reports[3].title,exact:true}).evaluate(element=>element.scrollIntoView({block:'start'}));await page.evaluate(()=>window.scrollBy(0,-32));await page.screenshot({path:join(capture,'screenshots','review.png'),animations:'disabled'});}
  await page.goto(origin+'/settings');await page.getByRole('heading',{name:'People & permissions',exact:true}).waitFor();await page.getByText('sam@claim.test',{exact:true}).waitFor();if(capture){await page.getByRole('heading',{name:'People & permissions',exact:true}).evaluate(element=>element.scrollIntoView({block:'start'}));await page.evaluate(()=>window.scrollBy(0,-32));await page.screenshot({path:join(capture,'screenshots','settings.png'),animations:'disabled'});}
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);await context.close();await verifyOpenReport(browser,origin,employee,admin,db);await browser.close();browser=undefined;
  const batch=await json(await finance.post('/api/export',{data:{}}));assert.equal(batch.reportCount,1);for(const format of ['csv','pdf']){const exported=await finance.get(`/api/export?id=${batch.id}&format=${format}`);assert.equal(exported.status(),200);assert.ok((await exported.body()).length>100);}
  const financeBrowser=await chromium.launch();
  try {
    const financeView=await financeBrowser.newContext({viewport:{width:375,height:812},ignoreHTTPSErrors:true,storageState:await finance.storageState()});
    const financePage=await financeView.newPage();
    await financePage.goto(origin+'/claims?id='+reports[4].id);
    const csv=financePage.getByRole('button',{name:'Download CSV',exact:true}).last();
    await csv.waitFor();
    assert.equal(await financePage.evaluate(()=>document.documentElement.scrollWidth),375);
    await csv.focus();
    assert.ok(await csv.evaluate(element=>document.activeElement===element));
    const download=financePage.waitForEvent('download');
    await financePage.keyboard.press('Enter');
    assert.match((await download).suggestedFilename(),/\.csv$/);
    await mkdir('test-results',{recursive:true});
    await financePage.screenshot({path:'test-results/finance-375.png',animations:'disabled',fullPage:true});
  } finally {await financeBrowser.close();}
  await json(await employee.post('/api/claims',{data:{action:'comment',reportId:reports[0].id,body:'Verified persistent template edit'}}),201);
  await seed();
  if(localCapture){await stopLocal();startLocal();}
  else await exec('docker',['restart',name],{timeout:60000});
  await ready();
  const edited=await json(await employee.get(`/api/claims?id=${reports[0].id}`));assert.ok(edited.comments.some(comment=>comment.body==='Verified persistent template edit'));assert.deepEqual((await db.query('SELECT id,user_id,provider_id,account_id,password FROM auth_account ORDER BY id')).rows,migrated);

  browser=await chromium.launch();
  const enrollmentPage=await browser.newPage({ignoreHTTPSErrors:true});
  const invitationURL=new URL(invited.text.match(/https?:\/\/\S+/)[0]);
  assert.equal(invitationURL.origin,origin);
  assert.equal(invitationURL.pathname,'/invitation');
  await enrollmentPage.goto(invitationURL.href);
  await enrollmentPage.getByRole('link',{name:'Create account',exact:true}).click();
  await enrollmentPage.waitForURL(url=>url.pathname==='/sign-up'&&url.searchParams.get('next')===invitationURL.pathname+invitationURL.search);
  const signupPageURL=new URL(enrollmentPage.url());
  await expect(enrollmentPage.getByLabel('Your name')).toHaveCount(0);
  await expect(enrollmentPage.getByLabel('Password')).toHaveCount(0);
  await enrollmentPage.getByLabel('Email address').fill(invitee);
  const submitSignup=enrollmentPage.getByRole('button',{name:'Create account',exact:true});
  await submitSignup.click();
  await expect(enrollmentPage.getByRole('status')).toHaveText('Check your email for a link to finish creating your account.');
  await expect(enrollmentPage).toHaveURL(signupPageURL.href);
  await json(await enrollmentPage.request.get(origin+'/api/me'),401);
  await json(await anonymous.post('/api/jobs/tick',{headers:{authorization:'Bearer '+callback.token},data:{}}));
  const findSignupMail=()=>aws.inbox.find(mail=>mail.to.includes(invitee)&&mail.subject.startsWith('Verify your email'));
  await expect.poll(()=>Boolean(findSignupMail())).toBe(true);
  const signupMail=findSignupMail();
  const enrollmentLink=signupMail?.text.match(/https?:\/\/\S+/)?.[0];
  assert.ok(enrollmentLink,'Enrollment email contains a link');
  const enrollmentURL=new URL(enrollmentLink);
  assert.equal(enrollmentURL.origin,origin);
  assert.equal(enrollmentURL.pathname,'/sign-up');
  assert.ok(enrollmentURL.searchParams.get('next')===invitationURL.pathname+invitationURL.search);
  await enrollmentPage.goto(enrollmentURL.href);
  await enrollmentPage.getByLabel('Email address').fill(invitee);
  await enrollmentPage.getByLabel('Your name').fill('Template invitee');
  await enrollmentPage.getByLabel('Password').fill(randomUUID());
  await submitSignup.click();
  await enrollmentPage.waitForURL(url=>url.href===invitationURL.href);
  await expect(enrollmentPage.getByRole('button',{name:'Accept invitation',exact:true})).toBeEnabled();
  assert.equal((await json(await enrollmentPage.request.get(origin+'/api/me'))).user.emailVerified,true);

  console.info(`PASS: Claim ${localCapture?'standalone build':'production image'} with PostgreSQL/TLS, four roles, managed provider fixtures, private receipt bytes, image/PDF OCR, immutable finance exports, browser gallery and edit/reseed/restart persistence.`);
 }finally{await browser?.close();for(const context of contexts)await context.dispose();if(started)await exec('docker',['rm','--force',name],{timeout:30000});await stopLocal();if(proxy)await new Promise(resolve=>proxy.close(resolve));await aws?.close();await identity?.close();await db.end();await rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
