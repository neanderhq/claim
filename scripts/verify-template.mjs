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
const secondCompanyReportTitle='Report in the second company';
async function json(response,status=200){assert.equal(response.status(),status,await response.text());return status>=400?undefined:response.json();}

async function verifyOpenReport(browser,origin,storageState,report,otherCompany){
 const context=await browser.newContext({ignoreHTTPSErrors:true,storageState});
 try{
  await context.addInitScript(company=>localStorage.setItem('claim-company',company),companyId);
  const page=await context.newPage();
  const url=origin+'/claims?id='+report.id;
  const detailUrl=origin+'/api/claims?id='+report.id;
  const now=Date.now();
  await page.clock.install({time:new Date(now)});
  await page.clock.pauseAt(new Date(now+60000));
  let detailFailure;
  await page.route(detailUrl,route=>{
   if(detailFailure==='stalled')return;
   if(detailFailure==='offline')return route.abort('internetdisconnected');
   if(detailFailure)return route.fulfill({status:detailFailure,body:'Request failed'});
   return route.continue();
  });
  await page.goto(url);
  await expect(page.getByRole('heading',{name:report.title,exact:true})).toBeVisible();
  const title=page.getByRole('textbox',{name:'Report title',exact:true});
  const rename=page.getByRole('button',{name:'Rename report',exact:true});
  const savedTitle='Client workshop expenses';
  const saved=page.getByRole('status').getByText('Saved.',{exact:true});
  const heading=page.getByRole('heading',{name:savedTitle,exact:true});
  await title.fill(savedTitle);
  await rename.dispatchEvent('click');
  await expect(heading).toBeVisible();
  await expect(saved).toBeVisible();
  await expect(rename).toBeEnabled();

  const originalExpense=page.locator('article.claim-card').filter({has:page.getByRole('heading',{name:new RegExp(' · '+report.merchant+'$')})});
  const notes=originalExpense.getByRole('textbox',{name:'Notes',exact:true});
  await notes.fill('Unsaved receipt note');
  detailFailure='offline';
  const offline=page.getByRole('status').getByText('Could not reach Claim. Check your connection and try again.',{exact:true});
  const retry=page.getByRole('button',{name:'Retry report refresh',exact:true});
  await page.clock.runFor(5000);
  await expect(offline).toBeVisible({timeout:15000});
  await expect(saved).toBeVisible();
  await expect(heading).toBeVisible();
  await expect(notes).toHaveValue('Unsaved receipt note');

  async function retryReport(){
   detailFailure=undefined;
   // The browser clock is paused, so only the button can start this request.
   await Promise.all([page.waitForRequest(detailUrl,{timeout:5000}),retry.dispatchEvent('click')]);
  }
  await retryReport();
  await expect(offline).toBeHidden();
  await expect(retry).toBeHidden();
  await expect(saved).toBeVisible();
  await expect(notes).toHaveValue('Unsaved receipt note');
  await expect(page).toHaveURL(url);

  async function openReport(reportTitle){
   const button=page.getByRole('button',{name:reportTitle,exact:true});
   if(!await button.isVisible())await page.getByText('Reports and filters',{exact:true}).dispatchEvent('click');
   await expect(button).toBeVisible();
   await button.dispatchEvent('click');
   await expect(page.getByRole('heading',{name:reportTitle,exact:true})).toBeVisible();
  }
  const otherReport=reports[2];
  await openReport(otherReport.title);
  await expect(saved).toBeHidden();
  await openReport(savedTitle);

  await title.fill(' ');
  await rename.dispatchEvent('click');
  const validation=page.getByRole('status').getByText('Report title is required (maximum 160 characters).',{exact:true});
  await expect(validation).toBeVisible();
  await expect(title).toHaveValue(' ');

  detailFailure='stalled';
  await Promise.all([page.waitForRequest(detailUrl,{timeout:5000}),page.clock.runFor(5000)]);
  await page.clock.runFor(10000);
  const timedOut=page.getByRole('status').getByText('Claim took too long to respond. Try again.',{exact:true});
  await expect(timedOut).toBeVisible();
  await expect(heading).toBeVisible();
  await expect(validation).toBeVisible();
  await expect(title).toHaveValue(' ');
  await expect(notes).toHaveValue('Unsaved receipt note');

  const headers={'x-claim-company':companyId,origin};
  const serverDetail=await json(await page.request.get(detailUrl,{headers}));
  const newerTitle='Client workshop updated elsewhere';
  await json(await page.request.post(origin+'/api/claims',{headers,data:{
   action:'title',reportId:report.id,version:serverDetail.report.version,title:newerTitle,
  }}));
  await retryReport();
  const newerHeading=page.getByRole('heading',{name:newerTitle,exact:true});
  await expect(newerHeading).toBeVisible();
  await expect(timedOut).toBeHidden();
  await expect(retry).toBeHidden();
  await expect(validation).toBeVisible();
  await expect(title).toHaveValue(' ');
  await expect(notes).toHaveValue('Unsaved receipt note');
  await expect(page).toHaveURL(url);

  await openReport(otherReport.title);
  await expect(validation).toBeHidden();
  await openReport(newerTitle);

  // Let a validation response finish after the user opens a different report.
  let releaseSave;
  const pendingSave=new Promise(resolve=>{releaseSave=resolve;});
  await page.route(origin+'/api/claims',async route=>{
   const response=await route.fetch();
   await pendingSave;
   await route.fulfill({response});
  },{times:1});
  const create=page.getByRole('button',{name:'Create draft',exact:true});
  try{
   await title.fill(' ');
   await Promise.all([page.waitForRequest(origin+'/api/claims',{timeout:5000}),rename.dispatchEvent('click')]);
   await openReport(otherReport.title);
   await expect(create).toBeDisabled();
  }finally{
   releaseSave();
  }
  await expect(create).toBeEnabled();
  await expect(validation).toBeHidden();
  await openReport(newerTitle);

  const addForm=page.getByRole('heading',{name:'Add an expense',exact:true}).locator('..');
  const addExpense=addForm.getByRole('button',{name:'Add expense',exact:true});
  const merchant=addForm.getByRole('textbox',{name:'Merchant',exact:true});
  const addNotes=addForm.getByRole('textbox',{name:'Notes',exact:true});
  const submittedMerchant='Saved while changing reports';
  for(const newerDraft of ['', 'Next expense in progress']){
   await merchant.fill(submittedMerchant+(newerDraft?' again':''));
   const submitted=await merchant.inputValue();
   await addForm.getByLabel('Expense date',{exact:true}).fill('2026-11-24');
   await addForm.getByRole('textbox',{name:'Original amount (decimal, no separators)',exact:true}).fill('12.30');
   const addResponse=Promise.withResolvers();
   await page.route(origin+'/api/claims',async route=>{
    const response=await route.fetch();
    await addResponse.promise;
    await route.fulfill({response});
   },{times:1});
   try{
    await Promise.all([page.waitForRequest(origin+'/api/claims',{timeout:5000}),addExpense.dispatchEvent('click')]);
    await expect(addExpense).toBeDisabled();
    if(newerDraft)await addNotes.fill(newerDraft);
    await openReport(otherReport.title);
    await expect(create).toBeDisabled();
   }finally{
    addResponse.resolve();
   }
   await expect(create).toBeEnabled();
   await openReport(newerTitle);
   await expect(page.getByRole('heading',{name:new RegExp('^Expense [0-9]+ · '+submitted+'$')})).toHaveCount(1);
   await expect(merchant).toHaveValue(newerDraft?submitted:'');
   await expect(addNotes).toHaveValue(newerDraft);
  }

  const saveExpense=originalExpense.getByRole('button',{name:'Save expense',exact:true});
  const submittedNote='Submitted expense note';
  const newerNote='Edited while the expense save was pending';
  const expenseSave=Promise.withResolvers();
  await page.route(origin+'/api/claims',async route=>{
   const response=await route.fetch();
   await expenseSave.promise;
   await route.fulfill({response});
  },{times:1});
  try{
   await notes.fill(submittedNote);
   await Promise.all([page.waitForRequest(origin+'/api/claims',{timeout:5000}),saveExpense.dispatchEvent('click')]);
   await expect(saveExpense).toBeDisabled();
   await notes.fill(newerNote);
   detailFailure='offline';
  }finally{
   expenseSave.resolve();
  }
  await expect(offline).toBeVisible();
  await expect(saved).toBeVisible();
  await expect(saveExpense).toBeEnabled();
  const savedDetail=await json(await page.request.get(detailUrl,{headers}));
  assert.equal(savedDetail.lines.find(line=>line.id===report.lineId).notes,submittedNote);
  await retryReport();
  await expect(retry).toBeHidden();
  await expect(saved).toBeVisible();
  await expect(notes).toHaveValue(newerNote);
  await expect(page).toHaveURL(url);

  const comment=page.getByRole('textbox',{name:'Add a comment',exact:true});
  const postComment=page.getByRole('button',{name:'Post comment',exact:true});
  const submittedComment='Submitted report comment';
  const newerComment='Edited while the comment save was pending';
  const commentSave=Promise.withResolvers();
  await page.route(origin+'/api/claims',async route=>{
   const response=await route.fetch();
   await commentSave.promise;
   await route.fulfill({response});
  },{times:1});
  try{
   await comment.fill(submittedComment);
   await Promise.all([page.waitForRequest(origin+'/api/claims',{timeout:5000}),postComment.dispatchEvent('click')]);
   await expect(postComment).toBeDisabled();
   await comment.fill(newerComment);
   detailFailure='offline';
  }finally{
   commentSave.resolve();
  }
  await expect(offline).toBeVisible();
  await expect(saved).toBeVisible();
  await expect(postComment).toBeEnabled();
  await expect(comment).toHaveValue(newerComment);
  await retryReport();
  await expect(retry).toBeHidden();
  await expect(page.getByText(submittedComment)).toBeVisible();
  await expect(comment).toHaveValue(newerComment);
  await expect(page).toHaveURL(url);

  const expired='Your session has expired. Sign in to open this report.';
  const forbidden='You do not have access to this report.';
  const missing='Report not found or you do not have access to it.';
  const signIn=page.getByRole('link',{name:'Sign in again'});
  const signInHref='/sign-in?'+new URLSearchParams({next:'/claims?id='+report.id});
  const reportRow=page.getByRole('button',{name:newerTitle,exact:true});
  const otherReportRow=page.getByRole('button',{name:otherReport.title,exact:true});
  async function fillReportEditors(){
   await expect(newerHeading).toBeVisible();
   await title.fill('Unsaved report title');
   await comment.fill('Unsaved report comment');
   await expect(title).toHaveValue('Unsaved report title');
   await expect(comment).toHaveValue('Unsaved report comment');
  }
  async function expectReportDenied(message){
   await expect(page.getByRole('status').getByText(message,{exact:true})).toBeVisible({timeout:15000});
   await expect(newerHeading).toHaveCount(0);
   await expect(title).toHaveCount(0);
   await expect(comment).toHaveCount(0);
   await expect(retry).toBeHidden();
   await expect(offline).toBeHidden();
   await expect(page).toHaveURL(url);
  }

  async function pollDetail(){
   await Promise.all([page.waitForRequest(detailUrl,{timeout:5000}),page.clock.runFor(5000)]);
  }
  async function confirmOfflinePoll(){
   await Promise.all([
    page.waitForEvent('requestfailed',{predicate:request=>request.url()===detailUrl,timeout:5000}),
    pollDetail(),
   ]);
  }
  async function restoreDetail(){
   detailFailure=undefined;
   await pollDetail();
   await expect(newerHeading).toBeVisible();
   await expect(reportRow).toBeVisible();
  }
  async function expectListingDenied(wholeListing){
   await expect(reportRow).toHaveCount(0);
   if(wholeListing)await expect(otherReportRow).toHaveCount(0);
   else await expect(otherReportRow).toBeVisible();
  }

  if(!await reportRow.isVisible())await page.getByText('Reports and filters',{exact:true}).dispatchEvent('click');
  await expect(reportRow).toBeVisible();
  for(const [response,message] of [
   [{status:401,body:'Sign in to Claim to continue.'},expired],
   [{status:403,json:{error:'Company access is no longer active.',code:'company_access_lost'}},forbidden],
   [{status:404,json:{error:'Report not found.',code:'report_not_found'}},missing],
  ]){
   await fillReportEditors();
   const deniedSave=Promise.withResolvers();
   await page.route(origin+'/api/claims',async route=>{
    await deniedSave.promise;
    await route.fulfill(response);
   },{times:1});
   try{
    await Promise.all([page.waitForRequest(origin+'/api/claims',{timeout:5000}),rename.dispatchEvent('click')]);
    await expect(rename).toBeDisabled();
    detailFailure='offline';
   }finally{
    deniedSave.resolve();
   }
   await expectReportDenied(message);
   await expectListingDenied(response.status!==404);
   if(response.status===401)await expect(signIn).toHaveAttribute('href',signInHref);
   await confirmOfflinePoll();
   await expectReportDenied(message);
   await expectListingDenied(response.status!==404);
   await restoreDetail();
  }

  const receiptFile=originalExpense.getByLabel('Choose a receipt (JPEG, PNG or PDF; max 10 MB)',{exact:true});
  await fillReportEditors();
  await receiptFile.setInputFiles({name:'receipt.png',mimeType:'image/png',buffer:Buffer.from('receipt fixture')});
  const uploadUrl=origin+'/api/claims/'+report.id+'/receipts?lineId=*';
  await page.route(uploadUrl,route=>route.fulfill({status:401,body:'Sign in to Claim to continue.'}),{times:1});
  detailFailure='offline';
  await originalExpense.getByRole('button',{name:'Upload receipt',exact:true}).dispatchEvent('click');
  await expectReportDenied(expired);
  await expect(signIn).toHaveAttribute('href',signInHref);
  await confirmOfflinePoll();
  await expectReportDenied(expired);
  await restoreDetail();

  await fillReportEditors();
  await page.route(origin+'/api/claims',route=>route.fulfill({status:404,json:{error:'Line not found.'}}),{times:1});
  await saveExpense.dispatchEvent('click');
  await expect(page.getByRole('status').getByText('Line not found.',{exact:true})).toBeVisible();
  await expect(newerHeading).toBeVisible();
  await expect(title).toHaveValue('Unsaved report title');
  await expect(comment).toHaveValue('Unsaved report comment');

  // Hold a detail denial while a successful save queues its own refresh.
  const deniedDetail=Promise.withResolvers();
  await page.route(detailUrl,async route=>{
   await deniedDetail.promise;
   await route.fulfill({status:403,body:'Request failed'});
  },{times:1});
  try{
   await pollDetail();
   detailFailure='offline';
   await postComment.dispatchEvent('click');
   await expect(saved).toBeVisible();
   const queuedFailure=page.waitForEvent('requestfailed',{predicate:request=>request.url()===detailUrl,timeout:10000});
   deniedDetail.resolve();
   await queuedFailure;
  }finally{
   deniedDetail.resolve();
  }
  await expectReportDenied(forbidden);
  // Create stays disabled until the save's queued offline refresh settles.
  await expect(create).toBeEnabled();
  await expectReportDenied(forbidden);
  await expectListingDenied(false);
  await restoreDetail();

  await page.evaluate(()=>{
   const fetch=window.fetch;
   window.fetch=async (...args)=>{
    const response=await fetch(...args);
    const marker=response.headers.get('x-claim-probe');
    if(marker){
     const json=response.json.bind(response);
     response.json=()=>json().finally(()=>{
      // This task runs after the request's error-handling microtasks.
      const channel=new MessageChannel();
      channel.port1.onmessage=()=>{
       performance.mark(marker);
       channel.port1.close();
       channel.port2.close();
      };
      channel.port2.postMessage(null);
     });
    }
    return response;
   };
  });
  async function releaseDenialAfter(switchReport){
   const held=Promise.withResolvers();
   const marker=randomUUID();
   await page.route(detailUrl,async route=>{
    await held.promise;
    await route.fulfill({status:401,json:{error:'Request failed'},headers:{'x-claim-probe':marker}});
   },{times:1});
   try{
    await pollDetail();
    await switchReport();
   }finally{
    held.resolve();
   }
   await expect.poll(()=>page.evaluate(name=>performance.getEntriesByName(name).length,marker)).toBe(1);
   await page.clock.runFor(100);
  }
  // Returning to the original report still invalidates its previous request.
  await releaseDenialAfter(async()=>{
   await openReport(otherReport.title);
   await openReport(newerTitle);
  });
  await expect(signIn).toHaveCount(0);
  await expect(newerHeading).toBeVisible();
  await expect(title).toBeVisible();
  await expect(comment).toBeVisible();

  const companyPicker=page.getByLabel('Active company',{exact:true});
  const renamedSecondHeading=page.getByRole('heading',{name:'New title in the second company',exact:true});
  await releaseDenialAfter(async()=>{
   await companyPicker.selectOption(otherCompany);
   await expect(page).toHaveURL(origin+'/claims');
   await openReport(secondCompanyReportTitle);
   await title.fill('New title in the second company');
   await rename.dispatchEvent('click');
   await expect(renamedSecondHeading).toBeVisible();
   await expect(saved).toBeVisible();
   await title.fill('Unsaved title in the second company');
   await comment.fill('Unsaved comment in the second company');
  });
  await expect(companyPicker).toHaveValue(otherCompany);
  await expect(renamedSecondHeading).toBeVisible();
  await expect(title).toHaveValue('Unsaved title in the second company');
  await expect(comment).toHaveValue('Unsaved comment in the second company');
  await expect(saved).toBeVisible();
  await expect(signIn).toHaveCount(0);
  await expect(newerHeading).toHaveCount(0);
  await companyPicker.selectOption(companyId);
  await expect(page).toHaveURL(origin+'/claims');
  await openReport(newerTitle);
  if(!await reportRow.isVisible())await page.getByText('Reports and filters',{exact:true}).dispatchEvent('click');
  await expect(reportRow).toBeVisible();

  for(const [status,message] of [
   [401,expired],
   [403,forbidden],
   [404,missing],
  ]){
   await fillReportEditors();
   detailFailure=status;
   await page.clock.runFor(5000);
   await expectReportDenied(message);
   await expectListingDenied(status===401);
   if(status===401)await expect(signIn).toHaveAttribute('href',signInHref);
   detailFailure='offline';
   await confirmOfflinePoll();
   await expectReportDenied(message);
   await expectListingDenied(status===401);
   await restoreDetail();
  }

  const newTitle=page.getByRole('textbox',{name:'New report title',exact:true});
  if(!await newTitle.isVisible())await page.getByText('Reports and filters',{exact:true}).dispatchEvent('click');
  await newTitle.fill('Open-report recovery fixture');
  await create.dispatchEvent('click');
  await expect(page.getByRole('heading',{name:'Open-report recovery fixture',exact:true})).toBeVisible();
  await expect(saved).toBeVisible();
  await expect(validation).toBeHidden();
 }finally{await context.close();}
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
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);await context.close();await browser.close();browser=undefined;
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
  const otherCompany=randomUUID(),otherMembership=randomUUID();
  await db.query("INSERT INTO companies(id,name,currency) VALUES($1,'Recovery probe company','EUR')",[otherCompany]);
  await db.query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,5000)',[otherCompany]);
  await db.query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'employee')",[otherMembership,otherCompany,people[reports[0].owner].id]);
  await db.query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency) VALUES($1,$2,$3,$4,'EUR')",[randomUUID(),otherCompany,otherMembership,secondCompanyReportTitle]);
  await verifyOpenReport(browser,origin,await employee.storageState(),reports[0],otherCompany);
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
