import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { getPool } from '../db/client.ts';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { startAuthEmulator } from './test-native-auth.mjs';
import { startAwsFixture } from './test-native-aws.mjs';
import { freePort,waitReady } from './test-server.mjs';
import { handler } from '../lambda/claim-tick.mjs';
import { handler as ocrHandler } from '../lambda-ocr/claim-ocr.mjs';
import { choose, pickDay } from './form-controls.mjs';
const database = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid.example');
assert.ok(['127.0.0.1','localhost'].includes(database.hostname) && /^\/claim_test_[a-z0-9_]+$/.test(database.pathname), 'Use a migrated, empty disposable loopback Claim database');
assert.ok(process.env.CLAIM_CAPTURE_DIRECTORY,'Set CLAIM_CAPTURE_DIRECTORY for the browser evidence');
const region=await freePort();
const origin='http://127.0.0.1:'+region;
let server,browser,authFixture,aws,admin,member,publisher;
async function start(environment){server=spawn(process.execPath,['.next/standalone/server.js'],{env:environment,stdio:'inherit'});await waitReady(origin,()=>server.exitCode!==null);}
async function stop(){if(server?.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}}
const out=process.env.CLAIM_CAPTURE_DIRECTORY;
const capture=async (page,name)=>{
  const box=await page.evaluate(()=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth}));
  assert.equal(box.scroll,box.viewport,name+' fits the viewport');
  console.log(name,JSON.stringify(box));
  await page.screenshot({path:out+'/'+name+'.png',animations:'disabled',fullPage:true});await delay(850);
};
try {
assert.deepEqual((await getPool().query('SELECT (SELECT count(*)::int FROM companies) AS companies,(SELECT count(*)::int FROM auth_user) AS users')).rows[0],{companies:0,users:0});
authFixture=await startAuthEmulator();
aws=await startAwsFixture();
const id=randomBytes(3).toString('hex');
const publisherEmail='lena-'+id+'@cedar.example.invalid';
let currentPublisher=publisherEmail;
publisher=createServer((request,response)=>{
  if(request.method!=='POST'||request.url!=='/cloud/auth/first-publisher') { response.writeHead(404).end(); return; }
  response.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({email:currentPublisher}));
});
publisher.listen(0,'127.0.0.1');
await once(publisher,'listening');
const publisherUrl=`http://127.0.0.1:${publisher.address().port}/cloud/auth/first-publisher`;
const environment={...process.env,...authFixture.environment,...aws.environment,BETTER_AUTH_URL:origin,NEANDER_AUTH_FIRST_PUBLISHER_URL:publisherUrl,NODE_ENV:'production',PORT:String(region),HOSTNAME:'127.0.0.1'};
await start(environment);
const schedules=[...aws.schedules];
const schedule=schedules.find(([path])=>path.startsWith('/schedules/claim-jobs-'))?.[1];
const ocrSchedule=schedules.find(([path])=>path.startsWith('/schedules/claim-ocr-'))?.[1];
assert.equal(schedules.length,2);
assert.equal(schedule.Target.Arn,aws.environment.CLAIM_TICK_FUNCTION_ARN);
assert.equal(ocrSchedule.Target.Arn,aws.environment.CLAIM_OCR_FUNCTION_ARN);
assert.ok(schedules.every(([, {ScheduleExpression}])=>ScheduleExpression==='rate(1 minute)'));
process.env.CLAIM_TICK_URL=origin+'/api/jobs/tick';
process.env.CLAIM_OCR_URL=origin+'/api/jobs/ocr';
const event=JSON.parse(schedule.Target.Input),tick=()=>handler(event);
const ocrEvent=JSON.parse(ocrSchedule.Target.Input);
await assert.rejects(()=>handler({...event,token:'0'.repeat(64)}),/401/);
await assert.rejects(()=>ocrHandler(event),/401/);
await assert.rejects(()=>handler(ocrEvent),/401/);
const password='Claim fixture '+randomBytes(18).toString('hex');
await mkdir(out,{recursive:true});
browser=await chromium.launch();
const desktop=await browser.newContext({viewport:{width:1440,height:960},recordVideo:{dir:out,size:{width:1152,height:768}}}),phone=await browser.newContext({viewport:{width:375,height:812},recordVideo:{dir:out,size:{width:375,height:812}}});
admin=await desktop.newPage();member=await phone.newPage();
admin.setDefaultTimeout(7000); member.setDefaultTimeout(7000);
const report='Research workshop supplies';
const company='Cedar Instruments';
const person='mira-'+id+'@cedar.example.invalid';
async function queued(to,prefix){
  await tick();
  const messages=aws.inbox.filter(mail=>mail.to.includes(to)&&mail.subject.startsWith(prefix));
  assert.equal(messages.length,1,'One controlled managed email should arrive for '+prefix);
  const url=new URL(messages[0].text.match(/https?:\/\/\S+/)[0]);
  assert.equal(url.origin,origin);
  return url.href;
}
async function signup(page,email,name){
 await page.getByLabel('Email address').fill(email);
 await page.getByRole('button',{name:'Create account',exact:true}).click();
 await expect(page.getByRole('status')).toHaveText('Check your email for a link to finish creating your account.');
 assert.equal((await page.request.get(origin+'/api/me')).status(),401);
 await page.goto(await queued(email,'Verify your email'));
 const emailField=page.getByLabel('Email address');
 const originalViewport=page.viewportSize();
 if(page===admin) {
   const viewports=[{width:1440,height:900},{width:820,height:900},{width:375,height:812},
     {width:1280,height:600},{width:375,height:600}];
   for(const viewport of viewports){
     await page.setViewportSize(viewport);
     await capture(page,`enrollment-ready-${viewport.width}x${viewport.height}`);
   }
   await page.setViewportSize(originalViewport);
 }
 await emailField.fill(page===admin?'different@example.test':email);
 await page.getByLabel('Your name').fill(name);
 await page.getByLabel('Password',{exact:true}).fill(password);
 await page.getByRole('button',{name:'Create account',exact:true}).click();
 if(page===admin) {
   await expect(page.getByRole('status')).toHaveText('This link does not match the email address you entered.');
   assert.equal((await page.request.get(origin+'/api/me')).status(),401);
   for(const viewport of [{width:1440,height:900},{width:375,height:812}]){
     await page.setViewportSize(viewport);
     await capture(page,`enrollment-error-${viewport.width}x${viewport.height}`);
   }
   await page.setViewportSize(originalViewport);
   await emailField.fill(email);
   await page.getByRole('button',{name:'Create account',exact:true}).click();
 }
}
 await admin.goto(origin);await admin.getByRole('link',{name:'Create account',exact:true}).waitFor();
 await capture(admin,'candidate-entry-desktop');
 await member.goto(origin);await member.getByRole('link',{name:'Create account',exact:true}).waitFor();
 await capture(member,'candidate-entry-phone');
 await admin.getByRole('link',{name:'Create account',exact:true}).click();
 await admin.getByRole('link',{name:'Set up a company',exact:true}).click();
 await admin.waitForURL(url=>url.searchParams.get('next')==='/setup');
 await signup(admin,publisherEmail,'Lena Sol');
 await admin.getByLabel('Company name').fill(company);
 await admin.getByLabel('Receipt threshold').fill('10.00');
 currentPublisher='different@cedar.example.invalid';
 await admin.getByRole('button',{name:'Create company',exact:true}).focus();
 await admin.keyboard.press('Enter');
 await admin.getByText('Sign in with the email address you published with in Neander.',{exact:true}).waitFor();
 assert.equal(await admin.getByLabel('Company name').inputValue(),company);
 await admin.setViewportSize({width:375,height:812});
 await capture(admin,'candidate-setup-error-phone');
 await admin.setViewportSize({width:1440,height:960});
 currentPublisher=publisherEmail;
 await admin.getByRole('button',{name:'Create company',exact:true}).click();
 await admin.getByRole('heading',{name:'General',exact:true}).waitFor();
 await capture(admin,'candidate-policy-desktop');
 const sections=admin.getByRole('navigation',{name:'Settings'});
 await sections.getByRole('link',{name:'Categories',exact:true}).click();
 await admin.getByRole('button',{name:'Add category',exact:true}).click();
 const category=admin.getByRole('dialog',{name:'New category'});
 await category.getByLabel('New category').fill('Supplies');
 await category.getByRole('button',{name:'Add',exact:true}).click();
 await admin.getByRole('button',{name:'More for Supplies'}).waitFor();
 await sections.getByRole('link',{name:'People',exact:true}).click();
 await admin.getByRole('button',{name:'Invite a colleague',exact:true}).click();
 const invite=admin.getByRole('dialog',{name:'Invite a colleague'});
 await invite.getByLabel('Email address').fill(person);
 await invite.getByRole('button',{name:'Send invitation',exact:true}).click();
 await admin.getByText(person,{exact:true}).waitFor();
 const inviteUrl=await queued(person,'Your invitation');
 await member.goto(inviteUrl);await capture(member,'candidate-invite-phone');
 await member.getByRole('link',{name:'Create account',exact:true}).click();
 await signup(member,person,'Mira Chen');
 await member.getByRole('button',{name:'Accept invitation',exact:true}).waitFor();
 const acceptInvitation=member.getByRole('button',{name:'Accept invitation',exact:true});
 await expect(acceptInvitation).toBeEnabled();
 await acceptInvitation.focus();
 await member.keyboard.press('Enter');
 await member.getByRole('link',{name:'Open expense reports',exact:false}).waitFor();
 await capture(member,'candidate-workspace-phone');
 await member.goto(origin+'/settings?section=general');await member.getByRole('heading',{name:'General',exact:true}).waitFor();await capture(member,'candidate-settings-phone');await member.goto(origin);
 await member.getByRole('link',{name:'Open expense reports',exact:false}).click();
 await member.getByRole('button',{name:'New report',exact:true}).first().click();
 await member.getByLabel('New report title').fill(report);
 await member.getByRole('button',{name:'Create draft',exact:true}).click();
 await member.getByRole('heading',{name:report,exact:true}).waitFor();
 await member.getByRole('button',{name:'Add expense',exact:true}).click();
 const form=member.getByRole('dialog',{name:'Add an expense'});
 await form.getByLabel('Merchant',{exact:true}).fill('North Star Coffee');
 await pickDay(member,form,'expenseDate','2026-11-24');
 await choose(member,form,'Category','Supplies');
 await form.getByLabel('Business purpose',{exact:true}).fill('Team research workshop');
 await form.getByLabel('Original amount',{exact:true}).fill('18.40');
 await form.getByRole('button',{name:'Add expense',exact:true}).click();
 await member.getByRole('heading',{name:/Expense 1 · North Star Coffee/}).waitFor();
 await member.locator('input[type="file"][aria-label="Add a receipt"]').setInputFiles('tests/fixtures/coffee.png');
 await member.getByRole('button',{name:'Download coffee.png',exact:true}).waitFor();
 assert.equal((await ocrHandler(ocrEvent)).ocr,1);
 await member.reload();await member.getByRole('listitem').filter({hasText:'coffee.png'}).getByText('Text read',{exact:true}).filter({visible:true}).waitFor();
 await capture(member,'candidate-receipt-phone');
 await member.getByRole('button',{name:'Close',exact:true}).click();
 await member.getByRole('button',{name:'Submit for approval',exact:true}).focus();
 await member.keyboard.press('Enter');
 await member.locator('[data-page-heading]').getByText(/^(Submitted|Manager review|Finance review)$/).waitFor();
 const reportURL=member.url();
 assert.match(new URL(reportURL).searchParams.get('id'),/^[a-f0-9-]{36}$/);
 await admin.setViewportSize({width:375,height:812});
 await admin.goto(reportURL);
 await admin.getByRole('heading',{name:report,exact:true}).waitFor();
 const approve=admin.getByRole('button',{name:'Approve',exact:true});
 if(await approve.count()===0){const review=admin.getByRole('button',{name:/Start .*review/i});if(await review.count()) await review.click();}
 await approve.waitFor();
 await capture(admin,'candidate-review-phone');
 const returnReport=admin.getByRole('button',{name:'Request changes',exact:true});
 await returnReport.focus();await admin.keyboard.press('Enter');
 const dialog=admin.getByRole('dialog',{name:'Request changes'});
 await dialog.waitFor();
 const reason=dialog.getByLabel('Reason');
 assert.ok(await reason.evaluate(el=>el===document.activeElement));
 await reason.fill('Please confirm the project allocation.');
 await capture(admin,'candidate-review-dialog-phone');
 await dialog.getByRole('button',{name:'Send request'}).focus();
 await admin.keyboard.press('Enter');
 await admin.locator('[data-page-heading]').getByText('Changes requested',{exact:true}).waitFor();
 await capture(admin,'candidate-review-outcome-phone');
 await stop();await start(environment);
 assert.equal(aws.schedules.size,2);
 const receipt=(await getPool().query('SELECT id,sha256 FROM receipts')).rows[0];
 const companyId=(await getPool().query('SELECT id FROM companies')).rows[0].id;
 const path=origin+'/api/receipts/'+receipt.id;
 const original=await member.request.get(path,{headers:{'x-claim-company':companyId,Origin:origin}});
 assert.equal(original.status(),200,original.status()===200?'':await original.text());
 assert.deepEqual(await original.body(),await readFile('tests/fixtures/coffee.png'));
 assert.equal(createHash('sha256').update(await original.body()).digest('hex'),receipt.sha256);
 assert.equal((await fetch(path)).status,401);
 await member.reload();
 await member.getByText('Please confirm the project allocation.',{exact:true}).waitFor();
 await member.getByText(/Total EUR 18\.40/).waitFor();
 await member.locator('[data-page-heading]').getByText('Changes requested',{exact:true}).waitFor();
 await capture(member,'candidate-reopened-phone');
 const detail=await getPool().query('SELECT state,revision FROM expense_reports WHERE id=$1',[new URL(reportURL).searchParams.get('id')]);
 assert.equal(detail.rows[0].state,'changes_requested');assert.equal(detail.rows[0].revision,1);
 await desktop.close();await phone.close();
 console.log('Recording',await admin.video().path(),await member.video().path());
 console.log('PASS empty setup and policy, signed native Scheduler and managed email API protocol, Firebase tenant, invited employee, OCR, receipt bytes, keyboard review decision and restart');
}catch(error){if(admin)await capture(admin,'candidate-debug-admin').catch(()=>{});if(member)await capture(member,'candidate-debug-member').catch(()=>{});throw error;}
finally{await browser?.close();await stop();await aws?.close();await authFixture?.close();publisher?.close();await getPool().end();}
