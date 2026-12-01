// Actual production-image acceptance against disposable PostgreSQL and real HTTPS.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtemp,readFile,writeFile,mkdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium,request } from '@playwright/test';
import { Client } from 'pg';
import { companyId,people,reports } from './template-fixtures.mjs';
const exec=promisify(execFile);
async function json(response,status=200){assert.equal(response.status(),status,await response.text());return status>=400?undefined:response.json();}
async function main(){
 const image=process.env.NEANDER_TEMPLATE_IMAGE,database=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,password=process.env.DEMO_PASSWORD;
 assert.ok(image&&database&&password&&process.env.BETTER_AUTH_SECRET);
 assert.ok(['127.0.0.1','localhost'].includes(new URL(database).hostname),'Use a disposable loopback database.');
 await exec('pnpm',['exec','playwright','install','--with-deps','chromium'],{timeout:300000,maxBuffer:4*1024*1024});
 const directory=await mkdtemp(join(tmpdir(),'claim-template-')),name='claim-template-'+randomUUID().slice(0,12),contexts=[];
 const db=new Client({connectionString:database});await db.connect();
 const hostPort=Number(new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN||'http://127.0.0.1:8080').port||8080);
 let port=hostPort,browser,proxy,started=false;
 async function ready(){if(process.platform!=='linux')port=Number((await exec('docker',['port',name,'8080/tcp'])).stdout.trim().split(':').at(-1));for(let n=0;n<120;n++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)return;}catch{}await delay(500);}throw new Error('Claim image did not become ready.');}
 async function seed(){await exec('pnpm',['db:seed:template'],{env:{...process.env,DATABASE_URL:database},timeout:120000});}
 try{
  const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{timeout:30000});
  // A transparent local TLS terminator preserves real secure-cookie behavior.
  proxy=https.createServer({key:await readFile(key),cert:await readFile(cert)},(incoming,outgoing)=>{const forwarded=http.request({hostname:'127.0.0.1',port,path:incoming.url,method:incoming.method,headers:incoming.headers},response=>{outgoing.writeHead(response.statusCode||502,response.headers);response.pipe(outgoing);});forwarded.on('error',()=>{if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end('Upstream unavailable');});incoming.pipe(forwarded);});
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve);});const origin=`https://127.0.0.1:${proxy.address().port}`;
  const runtimeDatabase=new URL(database);if(process.platform==='darwin')runtimeDatabase.hostname='host.docker.internal';
  const bundle=join(directory,'environment');
  const config={DATABASE_URL:runtimeDatabase.href,BETTER_AUTH_URL:origin};for(const key of ['BETTER_AUTH_SECRET','EMAIL_OUTBOX_KEY','BACKUP_SIGNING_KEY','COMPANY_SETUP_KEY','JOB_TICK_SECRET']){assert.ok(process.env[key]?.length>=32,'Supply generated '+key);config[key]=process.env[key];}
  await writeFile(bundle,Object.entries(config).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o644});
  const networking=process.platform==='linux'?['--network','host','--env',`PORT=${hostPort}`]:['--publish','127.0.0.1::8080'];
  await exec('docker',['run','--detach','--name',name,'--mount',`type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,...networking,image],{timeout:60000});started=true;await ready();
  assert.equal((await exec('docker',['exec',name,'id','-u'])).stdout.trim(),'1000');
  async function client(company=true){const context=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true,extraHTTPHeaders:{origin,...(company?{'x-claim-company':companyId}:{})}});contexts.push(context);return context;}
  const hashes=(await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows;assert.equal(hashes.length,6);await seed();assert.deepEqual((await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows,hashes);
  const anonymous=await client();await json(await anonymous.get('/api/me'),401);
  const roles=new Map();for(const role of ['admin','manager','finance','employee']){const person=people.find(p=>p.role===role),context=await client();await json(await context.post('/api/auth/sign-in/email',{data:{email:person.email,password}}));const identity=await json(await context.get('/api/me'));assert.equal(identity.companies[0].company_id,companyId);assert.equal(identity.companies[0].role,role);roles.set(role,context);}
  const admin=roles.get('admin'),employee=roles.get('employee'),finance=roles.get('finance');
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
  const capture=process.env.CLAIM_CAPTURE_DIRECTORY;if(capture){await mkdir(join(capture,'screenshots'),{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:join(capture,'thumbnail.png'),animations:'disabled',fullPage:true});}
  await page.goto(origin+'/claims?id='+reports[0].id);await page.getByRole('heading',{name:reports[0].title,exact:true}).waitFor();await page.getByRole('button',{name:'Download original',exact:true}).waitFor();if(capture){await page.getByRole('heading',{name:reports[0].title,exact:true}).evaluate(element=>element.scrollIntoView({block:'start'}));await page.evaluate(()=>window.scrollBy(0,-32));await page.screenshot({path:join(capture,'screenshots','receipt.png'),animations:'disabled'});}
  await page.goto(origin+'/claims?id='+reports[3].id);await page.getByRole('heading',{name:reports[3].title,exact:true}).waitFor();if(capture){await page.getByRole('heading',{name:reports[3].title,exact:true}).evaluate(element=>element.scrollIntoView({block:'start'}));await page.evaluate(()=>window.scrollBy(0,-32));await page.screenshot({path:join(capture,'screenshots','review.png'),animations:'disabled'});}
  await page.goto(origin+'/settings');await page.getByRole('heading',{name:'People & permissions',exact:true}).waitFor();await page.getByText('sam@claim.test',{exact:true}).waitFor();if(capture){await page.getByRole('heading',{name:'People & permissions',exact:true}).evaluate(element=>element.scrollIntoView({block:'start'}));await page.evaluate(()=>window.scrollBy(0,-32));await page.screenshot({path:join(capture,'screenshots','settings.png'),animations:'disabled'});}
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);await context.close();await browser.close();browser=undefined;
  const batch=await json(await finance.post('/api/export',{data:{}}));assert.equal(batch.reportCount,1);for(const format of ['csv','pdf']){const exported=await finance.get(`/api/export?id=${batch.id}&format=${format}`);assert.equal(exported.status(),200);assert.ok((await exported.body()).length>100);}
  await json(await employee.post('/api/claims',{data:{action:'comment',reportId:reports[0].id,body:'Verified persistent template edit'}}),201);
  await seed();await exec('docker',['restart',name],{timeout:60000});await ready();const edited=await json(await employee.get(`/api/claims?id=${reports[0].id}`));assert.ok(edited.comments.some(comment=>comment.body==='Verified persistent template edit'));assert.deepEqual((await db.query('SELECT id,password FROM auth_account WHERE user_id=ANY($1::text[]) ORDER BY id',[people.map(person=>person.id)])).rows,hashes);
  console.info('PASS: actual Claim image/PostgreSQL/TLS, four roles, isolated receipt access, image/PDF OCR, immutable finance exports, browser gallery and edit/reseed/restart persistence.');
 }finally{await browser?.close();for(const context of contexts)await context.dispose();if(started)await exec('docker',['rm','--force',name],{timeout:30000});if(proxy)await new Promise(resolve=>proxy.close(resolve));await db.end();await rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
