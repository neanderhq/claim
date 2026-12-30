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
import { verifyReportDraftRecovery } from '../.neander/certify-browser.mjs';
const exec=promisify(execFile);
async function json(response,status=200){assert.equal(response.status(),status,await response.text());return status>=400?undefined:response.json();}
async function main(){
 const image=process.env.NEANDER_TEMPLATE_IMAGE,database=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,password=process.env.DEMO_PASSWORD;
 const capture=process.env.CLAIM_CAPTURE_DIRECTORY,localCapture=Boolean(capture&&process.env.CLAIM_CAPTURE_STANDALONE==='1');
 assert.ok((image||localCapture)&&database&&password&&process.env.BETTER_AUTH_SECRET);
 assert.ok(['127.0.0.1','localhost'].includes(new URL(database).hostname),'Use a disposable loopback database.');
 if(!localCapture)await exec('pnpm',['exec','playwright','install','--with-deps','chromium'],{timeout:300000,maxBuffer:4*1024*1024});
 const directory=await mkdtemp(join(tmpdir(),'claim-template-')),name='claim-template-'+randomUUID().slice(0,12),contexts=[];
 const runtimeSecrets=join(directory,'runtime-secrets');
 const db=new Client({connectionString:database});await db.connect();
 const hostPort=Number(new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN||'http://127.0.0.1:8080').port||8080);
 let port=localCapture?await freePort():hostPort,browser,proxy,identity,aws,local,config,started=false;
 async function ready(){if(!localCapture&&process.platform!=='linux')port=Number((await exec('docker',['port',name,'8080/tcp'])).stdout.trim().split(':').at(-1));for(let n=0;n<120;n++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)return;}catch{}if(local?.exitCode!=null)throw new Error('Claim standalone process exited.');await delay(500);}throw new Error('Claim did not become ready.');}
 async function seed(){await exec('pnpm',['db:seed:template'],{env:{...process.env,DATABASE_URL:database},timeout:120000});}
 function startLocal(){local=spawn(process.execPath,['.next/standalone/server.js'],{env:{...process.env,...config,NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:String(port)},stdio:'inherit'});}
 async function stopLocal(){if(local?.exitCode===null){const exited=once(local,'exit');local.kill('SIGTERM');await exited;}}
 async function restart(){
  if(localCapture){await stopLocal();startLocal();}
  else await exec('docker',['restart',name],{timeout:60000});
  await ready();
 }
 try{
  const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{timeout:30000});
  // A transparent local TLS terminator preserves real secure-cookie behavior.
  proxy=https.createServer({key:await readFile(key),cert:await readFile(cert)},(incoming,outgoing)=>{const forwarded=http.request({hostname:'127.0.0.1',port,path:incoming.url,method:incoming.method,headers:incoming.headers},response=>{outgoing.writeHead(response.statusCode||502,response.headers);response.pipe(outgoing);});forwarded.on('error',()=>{if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end('Upstream unavailable');});incoming.pipe(forwarded);});
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve);});const origin=`https://127.0.0.1:${proxy.address().port}`;
  const runtimeDatabase=new URL(database);if(!localCapture&&process.platform==='darwin')runtimeDatabase.hostname='host.docker.internal';
  await mkdir(runtimeSecrets,{mode:0o755});
  const bundle=join(runtimeSecrets,'neander_environment');
  const previewHelper=join(runtimeSecrets,'preview-owner.cjs');
  const previewOwner=join(runtimeSecrets,'preview-owner.json');
  const mountedPreviewHelper='/run/secrets/preview-owner.cjs';
  await writeFile(previewOwner,'null',{mode:0o644});
  await writeFile(previewHelper,`
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
exports.requestPreviewOwner = async () => JSON.parse(await readFile(join(__dirname, 'preview-owner.json'), 'utf8'));
`,{mode:0o644});
  identity=await startAuthEmulator();
  aws=await startAwsFixture();
  config={...(localCapture?identity.environment:identity.containerEnvironment),...(localCapture?aws.environment:aws.containerEnvironment),DATABASE_URL:runtimeDatabase.href,BETTER_AUTH_URL:origin};for(const key of ['BETTER_AUTH_SECRET','EMAIL_OUTBOX_KEY','BACKUP_SIGNING_KEY','JOB_TICK_SECRET']){assert.ok(process.env[key]?.length>=32,'Supply generated '+key);config[key]=process.env[key];}
  config.NEANDER_AUTH_FIRST_PUBLISHER_URL='';
  config.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER=localCapture?previewHelper:mountedPreviewHelper;
  async function writeEnvironment(){
    await writeFile(bundle,Object.entries(config).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o644});
  }
  await writeEnvironment();
  const networking=process.platform==='linux'?['--network','host','--env',`PORT=${hostPort}`]:['--publish','127.0.0.1::8080'];
  if(localCapture)startLocal();
  else {
    await exec('docker',['run','--detach','--name',name,
      '--mount',`type=bind,src=${runtimeSecrets},dst=/run/secrets,readonly`,...networking,image],{timeout:60000});started=true;
  }
  await ready();
  if(!localCapture)assert.equal((await exec('docker',['exec',name,'id','-u'])).stdout.trim(),'1000');
  async function client(company=true){const context=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true,extraHTTPHeaders:{origin,...(company?{'x-claim-company':companyId}:{})}});contexts.push(context);return context;}
  const hashes=(await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows;assert.equal(hashes.length,6);await seed();assert.deepEqual((await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows,hashes);
  const anonymous=await client();await json(await anonymous.get('/api/me'),401);
  const previewSignup=await anonymous.post('/api/auth/sign-up/email',{
    data:{email:'unverified-preview-owner@claim.example.invalid',callbackURL:'/setup'},
  });
  assert.equal(previewSignup.status(),403);
  assert.equal((await previewSignup.json()).error,'Only the verified project owner can set up a company in Preview.');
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
  const schedules=[...aws.schedules];
  const schedule=schedules.find(([path])=>path.startsWith('/schedules/claim-jobs-'))?.[1];
  const ocrSchedule=schedules.find(([path])=>path.startsWith('/schedules/claim-ocr-'))?.[1];
  assert.equal(schedules.length,2);
  assert.equal(schedule.Target.Arn,aws.environment.CLAIM_TICK_FUNCTION_ARN);
  assert.equal(ocrSchedule.Target.Arn,aws.environment.CLAIM_OCR_FUNCTION_ARN);
  assert.ok(schedules.every(([, {ScheduleExpression}])=>ScheduleExpression==='rate(1 minute)'));
  const callback=JSON.parse(schedule.Target.Input);
  const ocrCallback=JSON.parse(ocrSchedule.Target.Input);
  const invitee='image-fixture-invite@claim.example.invalid';
  await json(await admin.post('/api/settings',{data:{action:'invite',email:invitee,role:'employee'}}));
  await json(await anonymous.post('/api/jobs/tick',{headers:{authorization:'Bearer '+callback.token},data:{}}));
  const invited=aws.inbox.find(mail=>mail.to.includes(invitee));
  assert.ok(invited?.text.includes(origin+'/invitation?token='));
  // A draft that was never sent is private to its owner, also for an administrator.
  const listing=await json(await admin.get('/api/claims')),sent=reports.filter(report=>report.state!=='draft');assert.deepEqual(listing.reports.map(report=>report.id).sort(),sent.map(report=>report.id).sort());assert.equal(listing.count,sent.length);await json(await admin.get(`/api/claims?id=${reports[0].id}`),404);assert.equal((await admin.get('/api/receipts/'+reports[0].receiptId)).status(),404);assert.equal((await json(await admin.get('/api/settings'))).people.length,6);
  await json(await employee.post('/api/settings',{data:{action:'category',name:'Must fail'}}),403);
  await json(await admin.post('/api/settings',{headers:{origin:'https://other.apps.neander.ai'},data:{action:'category',name:'Must fail'}}),403);
  await json(await employee.get(`/api/claims?id=${reports[1].id}`),404);
  const detail=await json(await employee.get(`/api/claims?id=${reports[0].id}`));assert.equal(detail.lines.length,1);assert.equal(detail.exceptions.length,0);
  const receipt=await employee.get('/api/receipts/'+reports[0].receiptId);assert.equal(receipt.status(),200);const expected=(await db.query('SELECT sha256 FROM receipts WHERE id=$1',[reports[0].receiptId])).rows[0].sha256;assert.equal(createHash('sha256').update(await receipt.body()).digest('hex'),expected);
  // Exercise the shipped child-process OCR for a fictional image and PDF.
  await json(await anonymous.post('/api/jobs/tick',{data:{}}),401);
  await json(await anonymous.post('/api/jobs/ocr',{headers:{authorization:'Bearer '+callback.token},data:{}}),401);
  await json(await anonymous.post('/api/jobs/tick',{headers:{authorization:'Bearer '+ocrCallback.token},data:{}}),401);
  await db.query("UPDATE receipt_jobs SET status='failed',last_error=$1 WHERE receipt_id=$2",
    ['This receipt needs more time. Choose Retry local extraction to run it now.',reports[0].receiptId]);
  for(let index=0;index<reports.length;index++){
    const result=await json(await anonymous.post('/api/jobs/ocr',{headers:{authorization:'Bearer '+ocrCallback.token},data:{}}));
    assert.equal(result.ocr,1);
  }
  const ocr=(await db.query('SELECT r.mime,j.status,j.result FROM receipt_jobs j JOIN receipts r ON r.id=j.receipt_id WHERE j.result IS NOT NULL')).rows;assert.ok(ocr.some(row=>row.mime==='image/png'&&row.result.amount?.value),'Image OCR must produce candidates');assert.ok(ocr.some(row=>row.mime==='application/pdf'&&row.result.amount?.value),'PDF OCR must produce candidates');
  const recovered=(await db.query('SELECT status,attempts,last_error FROM receipt_jobs WHERE receipt_id=$1',[reports[0].receiptId])).rows[0];
  assert.deepEqual(recovered,{status:'ok',attempts:1,last_error:null});
  browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1500,height:1000},ignoreHTTPSErrors:true,storageState:await admin.storageState()});const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/claims');await page.getByRole('heading',{name:'Expense reports',exact:true}).waitFor();await page.getByText(`${sent.length} matching reports`,{exact:true}).waitFor();
  await page.goto(origin+'/');await page.getByRole('link',{name:/^In review 3 reports/}).waitFor();await page.getByRole('link',{name:reports[4].title}).waitFor();
  if(capture){await mkdir(join(capture,'screenshots'),{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:join(capture,'thumbnail.png'),animations:'disabled',fullPage:true});}
  await page.goto(origin+'/claims?id='+reports[5].id);await page.getByRole('heading',{name:reports[5].title,exact:true}).waitFor();await page.getByRole('button',{name:/^Open expense 1,/}).click();await page.getByRole('button',{name:/^Download /}).first().waitFor();await page.waitForFunction(()=>[...document.querySelectorAll('[role=dialog] img')].some(image=>image.complete&&image.naturalWidth>100));if(capture){await page.screenshot({path:join(capture,'screenshots','receipt.png'),animations:'disabled'});}
  await page.goto(origin+'/claims?id='+reports[3].id);await page.getByRole('heading',{name:reports[3].title,exact:true}).waitFor();if(capture){await page.screenshot({path:join(capture,'screenshots','review.png'),animations:'disabled'});}
  await page.goto(origin+'/settings?section=people');await page.getByRole('heading',{name:'People',exact:true}).waitFor();await page.getByRole('row',{name:/sam@claim\.test/}).waitFor();if(capture){await page.screenshot({path:join(capture,'screenshots','settings.png'),animations:'disabled'});}
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);await context.close();await browser.close();browser=undefined;
  const batch=await json(await finance.post('/api/export',{data:{}}));assert.equal(batch.reportCount,1);for(const format of ['csv','pdf']){const exported=await finance.get(`/api/export?id=${batch.id}&format=${format}`);assert.equal(exported.status(),200);assert.ok((await exported.body()).length>100);}
  const financeBrowser=await chromium.launch();
  try {
    const financeView=await financeBrowser.newContext({viewport:{width:375,height:812},ignoreHTTPSErrors:true,storageState:await finance.storageState()});
    const financePage=await financeView.newPage();
    await financePage.goto(origin+'/claims?id='+reports[4].id);
    const csv=financePage.getByRole('button',{name:/^More for export/}).last();
    await csv.waitFor();
    assert.equal(await financePage.evaluate(()=>document.documentElement.scrollWidth),375);
    await csv.focus();
    assert.ok(await csv.evaluate(element=>document.activeElement===element));
    const download=financePage.waitForEvent('download');
    await financePage.keyboard.press('Enter');
    await financePage.getByRole('menuitem',{name:'Download CSV'}).press('Enter');
    assert.match((await download).suggestedFilename(),/\.csv$/);
    await mkdir('test-results',{recursive:true});
    await financePage.screenshot({path:'test-results/finance-375.png',animations:'disabled',fullPage:true});
  } finally {await financeBrowser.close();}
  await json(await employee.post('/api/claims',{data:{action:'comment',reportId:reports[0].id,body:'Verified persistent template edit'}}),201);
  await seed();
  await restart();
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
  await expect(enrollmentPage.getByLabel('Password',{exact:true})).toHaveCount(0);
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
  await enrollmentPage.getByLabel('Password',{exact:true}).fill(randomUUID());
  await submitSignup.click();
  await enrollmentPage.waitForURL(url=>url.href===invitationURL.href);
  await expect(enrollmentPage.getByRole('button',{name:'Accept invitation',exact:true})).toBeEnabled();
  assert.equal((await json(await enrollmentPage.request.get(origin+'/api/me'))).user.emailVerified,true);

  const owner=(await json(await admin.get('/api/me'))).user;
  const outsider=(await json(await employee.get('/api/me'))).user;
  assert.equal(owner.emailVerified,true);
  assert.equal(outsider.emailVerified,true);
  assert.notEqual(owner.email,outsider.email);
  const setupCompany=(session,name)=>session.post('/api/setup',{data:{name,currency:'USD'}});
  async function assertSetupDenied(session,name,status,message){
    const response=await setupCompany(session,name);
    assert.equal(response.status(),status,await response.text());
    assert.equal((await response.json()).error,message);
    assert.equal((await db.query('SELECT id FROM companies WHERE name=$1',[name])).rowCount,0);
  }
  async function assertSetupAdmin(session,name){
    const {companyId:created}=await json(await setupCompany(session,name),201);
    assert.ok(created && created!==companyId);
    const settings=await json(await session.get('/api/settings',{headers:{'x-claim-company':created}}));
    assert.equal(settings.role,'admin');
    assert.equal(settings.company.name,name);
    return created;
  }
  async function removeSetupCompany(id){
    await db.query('BEGIN');
    try{
      await db.query('DELETE FROM foundation_audit WHERE company_id=$1',[id]);
      await db.query('DELETE FROM memberships WHERE company_id=$1',[id]);
      await db.query('DELETE FROM company_policy WHERE company_id=$1',[id]);
      await db.query('DELETE FROM categories WHERE company_id=$1',[id]);
      await db.query('DELETE FROM companies WHERE id=$1',[id]);
      await db.query('COMMIT');
    }catch(error){
      await db.query('ROLLBACK');
      throw error;
    }
  }

  const previewName='Fictional Preview setup '+randomUUID();
  await assertSetupDenied(admin,previewName,403,'Only the verified project owner can set up a company in Preview.');
  await writeFile(previewOwner,JSON.stringify(owner.email));
  // Docker Desktop shows a changed file in parts for a moment.
  if(process.platform!=='linux')await delay(1000);
  await assertSetupDenied(employee,previewName,403,'Sign in with the email address you published with in Neander.');
  await removeSetupCompany(await assertSetupAdmin(admin,previewName));
  console.info('PASS: mounted Preview owner grants initial admin and refuses a null owner or a different verified tenant user.');

  if(!localCapture){
    const publishedName='Fictional published setup '+randomUUID();
    config.NEANDER_AUTH_CREDENTIAL_MODE='app-pass';
    config.NEANDER_PUBLISHED_RUNTIME_URL='https://runtime.example.test';
    config.NEANDER_AUTH_FIRST_PUBLISHER_URL=config.NEANDER_PUBLISHED_RUNTIME_URL+'/cloud/auth/first-publisher';
    await writeEnvironment();
    await restart();
    await assertSetupDenied(admin,publishedName,503,'The verified Neander publisher is temporarily unavailable.');
    // The running image only sees this fixture through its read-only runtime mount.
    await writeFile(join(runtimeSecrets,'publisher-email.json'),JSON.stringify(owner.email),{mode:0o644});
    await writeFile(join(runtimeSecrets,'publisher.cjs'),`
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
exports.requestFirstPublisher = async () => {
  const email = JSON.parse(await readFile(join(__dirname, 'publisher-email.json'), 'utf8'));
  return Response.json({ email });
};
`,{mode:0o644});
    await removeSetupCompany(await assertSetupAdmin(admin,publishedName));
    console.info('PASS: the shipped image loads the mounted app-pass adapter, grants initial admin, and fails closed when it is absent.');
  }

  const draftCompany=randomUUID(),draftReport=randomUUID(),otherReport=randomUUID();
  const draftOwner={...people.find(person=>person.email==='sam@claim.test'),memberId:randomUUID()};
  const draftReviewer={...people.find(person=>person.role==='admin'),memberId:randomUUID()};
  const otherTitle='Fictional report for a separate trip';
  await db.query("INSERT INTO companies (id,name,currency) VALUES ($1,'Fictional draft recovery company','EUR')",[draftCompany]);
  await db.query('INSERT INTO company_policy (company_id) VALUES ($1)',[draftCompany]);
  await db.query("INSERT INTO memberships (id,company_id,user_id,role) VALUES ($1,$2,$3,'employee'),($4,$2,$5,'admin')",[draftOwner.memberId,draftCompany,draftOwner.id,draftReviewer.memberId,draftReviewer.id]);
  await db.query("INSERT INTO expense_reports (id,company_id,owner_id,title,currency) VALUES ($1,$2,$3,'Fictional workshop','EUR'),($4,$2,$3,$5,'EUR')",[draftReport,draftCompany,draftOwner.memberId,otherReport,otherTitle]);
  // The owner asked this reviewer for a reason, so both of them may open the draft.
  await db.query("INSERT INTO report_audit_links (id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) SELECT gen_random_uuid(),company_id,id,revision,revision,'reason_requested',$2,$3 FROM expense_reports WHERE id=$1",[draftReport,draftOwner.id,draftReviewer.memberId]);
  const draftPage=await browser.newPage({ignoreHTTPSErrors:true});
  await verifyReportDraftRecovery(draftPage,{
    origin,companyId:draftCompany,otherCompanyId:companyId,owner:draftOwner,reviewer:draftReviewer,
    reviewerCookies:(await admin.storageState()).cookies,outsiderCookies:(await finance.storageState()).cookies,
    password,reportId:draftReport,otherReportId:otherReport,otherTitle,
  });

  console.info(`PASS: Claim ${localCapture?'standalone build':'production image'} with PostgreSQL/TLS, four roles, managed provider fixtures, private receipt bytes, image/PDF OCR, immutable finance exports, browser gallery and edit/reseed/restart persistence.`);
 }finally{await browser?.close();for(const context of contexts)await context.dispose();if(started)await exec('docker',['rm','--force',name],{timeout:30000});await stopLocal();if(proxy)await new Promise(resolve=>proxy.close(resolve));await aws?.close();await identity?.close();await db.end();await rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
