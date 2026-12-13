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
async function verifyOpenReport(browser,origin,storageState,reportId,otherCompany,otherTitle){
 const context=await browser.newContext({ignoreHTTPSErrors:true,storageState});
 try{
  const page=await context.newPage();
  const reportPath='/claims?id='+reportId;
  const isReport=url=>url.pathname==='/api/claims'&&url.searchParams.get('id')===reportId;
  let detailFailure,listingFailure=false,heldRead,heldSave,timeoutRoute,holdRead=false,holdSave,actionFailure;
  let holdListing=false,heldListing;
  await page.route(url=>url.pathname==='/api/claims',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(request.method()==='POST'){
    if(actionFailure)return route.fulfill(actionFailure);
    if(holdSave===request.postDataJSON().action){
     holdSave=undefined;
     heldSave={route,response:await route.fetch()};
     return;
    }
   }else if(isReport(url)){
    if(holdRead){holdRead=false;heldRead=route;return;}
    if(detailFailure==='offline')return route.abort('internetdisconnected');
    if(detailFailure==='timeout'){timeoutRoute=route;return;}
    if(detailFailure)return route.fulfill({status:detailFailure,json:{error:'Report unavailable.'}});
   }else if(!url.searchParams.has('id')){
    if(holdListing){holdListing=false;heldListing={route,response:await route.fetch()};return;}
    if(listingFailure)return route.fulfill({status:503,json:{error:'Reports list unavailable.'}});
   }
   await route.continue();
  });
  const status=text=>page.getByRole('status').filter({hasText:text});
  const retry=page.getByRole('button',{name:'Retry report refresh'});
  const rename=page.getByRole('button',{name:'Rename report'});
  const create=page.getByRole('button',{name:'Create draft',includeHidden:true});
  const title=page.getByRole('textbox',{name:'Report title',exact:true});
  const comment=page.getByRole('textbox',{name:'Add a comment'});
  const add=page.getByRole('button',{name:'Add expense',exact:true});
  const addForm=add.locator('..');
  const merchant=addForm.getByLabel('Merchant');
  const heading=page.getByRole('heading',{name:'Report recovery renamed',exact:true});
  const signIn=page.getByRole('link',{name:'Sign in to reopen this report'});
  const waitForHold=callback=>expect.poll(callback,{timeout:12_000}).toBe(true);
  async function openReport(name){
   const button=page.getByRole('button',{name,exact:true,includeHidden:true});
   await expect(button).toHaveCount(1,{timeout:12_000});
   if(!await button.isVisible())await page.getByText('Reports and filters',{exact:true}).click();
   await button.click();
   await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  }
  async function assertDenial(code){
   const recovery={401:'Your session has expired.',403:'You do not have access to this report.',404:'Report not found or you do not have access to it.'};
   await expect(status(recovery[code])).toBeVisible({timeout:12_000});
   await expect(heading).toHaveCount(0);
   await expect(title).toHaveCount(0);
   await expect(comment).toHaveCount(0);
   await expect(add).toHaveCount(0);
   await expect(retry).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Report recovery renamed',exact:true,includeHidden:true})).toHaveCount(0);
   if(code===401)await expect(signIn).toHaveAttribute('href','/sign-in?'+new URLSearchParams({next:reportPath}));
   else await expect(signIn).toHaveCount(0);
  }

  await page.goto(origin+reportPath);
  await title.fill('Report recovery first save');
  holdSave='title';
  await rename.click();
  await waitForHold(()=>Boolean(heldSave));
  assert.ok(heldSave.response.ok());
  const originalVersion=heldSave.route.request().postDataJSON().version;
  holdRead=true;
  await heldSave.route.fulfill({response:heldSave.response});
  heldSave=undefined;
  await waitForHold(()=>Boolean(heldRead));
  const refreshed=await heldRead.fetch();
  assert.ok(refreshed.ok());
  const refreshedVersion=(await refreshed.json()).report.version;
  assert.equal(refreshedVersion,originalVersion+1);
  await expect(status('Saved.')).toBeVisible();
  await title.fill('Report recovery renamed');
  await expect(rename).toBeDisabled();
  await expect(add).toBeDisabled();
  await heldRead.fulfill({response:refreshed});
  heldRead=undefined;
  await expect(rename).toBeEnabled();
  const followUp=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/claims');
  await rename.click();
  const saved=await followUp;
  assert.equal(saved.request().postDataJSON().version,refreshedVersion);
  assert.ok(saved.ok());
  await expect(heading).toBeVisible();
  await expect(status('Saved.')).toBeVisible();
  await title.fill('');
  await page.getByRole('button',{name:'Rename report'}).click();
  await expect(status('Report title is required')).toBeVisible();

  await title.fill('Unsaved title');
  await comment.fill('Unsaved comment');
  await merchant.fill('Transit vendor');
  await addForm.getByLabel('Expense date').fill('2026-11-19');
  await addForm.getByLabel('Original amount').fill('12.50');
  detailFailure='offline';
  await expect(retry).toBeVisible({timeout:12_000});
  await expect(heading).toBeVisible();
  await expect(status('Report title is required')).toBeVisible();
  detailFailure='timeout';
  await retry.click();
  await expect(status('Claim took too long to respond.')).toBeVisible({timeout:15_000});
  await expect(heading).toBeVisible();
  detailFailure=undefined;
  await timeoutRoute.abort().catch(()=>{});
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(title).toHaveValue('Unsaved title');
  await expect(comment).toHaveValue('Unsaved comment');
  await expect(merchant).toHaveValue('Transit vendor');
  await expect(status('Report title is required')).toBeVisible();

  holdSave='comment';
  await page.getByRole('button',{name:'Post comment',exact:true}).click();
  await waitForHold(()=>Boolean(heldSave));
  await comment.fill('Newer comment while saving');
  await heldSave.route.fulfill({response:heldSave.response});
  heldSave=undefined;
  await expect(status('Saved.')).toBeVisible();
  await expect(comment).toHaveValue('Newer comment while saving');

  holdSave='line';
  await page.getByRole('button',{name:'Add expense',exact:true}).click();
  await waitForHold(()=>Boolean(heldSave));
  assert.ok(heldSave.response.ok());
  await openReport(reports[2].title);
  await openReport('Report recovery renamed');
  await expect(page.getByRole('heading',{name:/Expense \d+ · Transit vendor/})).toHaveCount(1);
  await expect(merchant).toHaveValue('Transit vendor');
  await heldSave.route.fulfill({response:heldSave.response});
  heldSave=undefined;
  await expect(merchant).toHaveValue('');

  for(const switchReport of [
   async()=>{
    await openReport(reports[2].title);
    await openReport('Report recovery renamed');
   },
   async()=>{
    await page.getByLabel('Active company').selectOption(otherCompany);
    await page.waitForURL(url=>!url.searchParams.has('id'));
    await openReport(otherTitle);
   },
  ]){
   holdRead=true;
   await waitForHold(()=>Boolean(heldRead));
   await switchReport();
   const response=page.waitForResponse(result=>isReport(new URL(result.url()))&&result.status()===404);
   await heldRead.fulfill({status:404,json:{error:'Report unavailable.'}});
   heldRead=undefined;
   await (await response).finished();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   await expect(status('Report not found or you do not have access')).toHaveCount(0);
   if(await page.getByLabel('Active company').inputValue()===otherCompany){
    await expect(page.getByRole('heading',{name:otherTitle,exact:true})).toBeVisible();
    await page.getByLabel('Active company').selectOption(companyId);
    await page.waitForURL(url=>!url.searchParams.has('id'));
    await openReport('Report recovery renamed');
   }else{
    await expect(heading).toBeVisible();
   }
  }

  await title.fill('Action-specific failure');
  for(const code of [403,404]){
   const error=`This action is unavailable (${code}).`;
   actionFailure={status:code,json:{error}};
   await rename.click();
   await expect(status(error)).toBeVisible();
   await expect(heading).toBeVisible();
   await expect(title).toBeVisible();
   await expect(comment).toBeVisible();
   await expect(add).toBeVisible();
  }
  for(const [code,access] of [[401,undefined],[403,'company'],[404,'report']]){
   actionFailure={status:code,json:{error:'This action is unavailable.',access}};
   await rename.click();
   await assertDenial(code);
   actionFailure=undefined;
   await page.goto(origin+reportPath);
   await expect(heading).toBeVisible();
  }
  for(const code of [401,403,404]){
   detailFailure=undefined;
   listingFailure=false;
   await page.goto(origin+reportPath);
   await expect(heading).toBeVisible();
   await title.fill('Open title edit');
   await comment.fill('Open comment edit');
   if(code===401){
    holdSave='comment';
    await page.getByRole('button',{name:'Post comment',exact:true}).click();
    await waitForHold(()=>Boolean(heldSave));
    assert.ok(heldSave.response.ok());
    await expect(create).toBeDisabled();
   }
   if(code===404){
    // Status totals include all visible reports even when the current page filters one out.
    await page.getByText('Reports and filters',{exact:true}).click();
    await page.getByRole('textbox',{name:'Search reports'}).fill(reports[2].title);
    await page.getByRole('button',{name:'Search',exact:true}).click();
    const totals=page.getByText(/^Permitted status totals:/);
    const count=page.getByText(/^\d+ matching reports$/);
    await expect(count).toHaveText('1 matching reports');
    await expect(totals).toHaveText(/Permitted status totals: .*draft \d+ · [\d.]+ [A-Z]{3}/);
    listingFailure=true;
    detailFailure='offline';
    await expect(retry).toBeVisible({timeout:12_000});
    holdRead=true;
    await retry.click();
    await waitForHold(()=>Boolean(heldRead));
    const failed=page.waitForEvent('requestfailed',{predicate:request=>isReport(new URL(request.url()))});
    holdListing=true;
    await retry.click();
    await failed;
    await waitForHold(()=>Boolean(heldListing));
    assert.ok(heldListing.response.ok());
    const staleListing=await heldListing.response.json();
    assert.equal(staleListing.count,1);
    assert.ok(staleListing.reports.every(report=>report.id!==reportId));
    await heldRead.fulfill({status:404,json:{error:'Report unavailable.'}});
    heldRead=undefined;
    await assertDenial(code);
    await expect(totals).toHaveText('Permitted status totals:');
    await expect(count).toHaveText('0 matching reports');
    const listingResponse=page.waitForResponse(response=>response.url()===heldListing.route.request().url()&&response.ok());
    await heldListing.route.fulfill({response:heldListing.response});
    await (await listingResponse).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await expect(totals).toHaveText('Permitted status totals:');
    await expect(count).toHaveText('0 matching reports');
   }else{
    detailFailure=code;
    await assertDenial(code);
   }
   if(heldSave){
    await heldSave.route.fulfill({response:heldSave.response});
    heldSave=undefined;
    await expect(create).toBeEnabled();
    await assertDenial(401);
    await expect(status('Saved.')).toHaveCount(0);
   }
  }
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
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);await context.close();
  const recoveryReport=await json(await employee.post('/api/claims',{data:{action:'create',title:'Report recovery fixture'}}),201);
  const otherCompany=randomUUID(),otherMembership=randomUUID(),otherTitle='Report in the second company';
  await db.query("INSERT INTO companies(id,name,currency) VALUES($1,'Recovery probe company','EUR')",[otherCompany]);
  await db.query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,5000)',[otherCompany]);
  await db.query("INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,'employee')",[otherMembership,otherCompany,people[reports[0].owner].id]);
  await db.query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency) VALUES($1,$2,$3,$4,'EUR')",[randomUUID(),otherCompany,otherMembership,otherTitle]);
  await verifyOpenReport(browser,origin,await employee.storageState(),recoveryReport.id,otherCompany,otherTitle);
  await browser.close();browser=undefined;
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
