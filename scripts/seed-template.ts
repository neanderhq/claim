// A compact fictional workspace. This explicit seed never resets a user's edits.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client,types } from 'pg';
import { hashPassword } from 'better-auth/crypto';
import { stableJson } from '../lib/expense-money';
import { fixtureId,companyId,people,reports } from './template-fixtures.mjs';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
// The same as in the app: a DATE is a calendar value, so a saved revision never holds a time.
types.setTypeParser(1082,value=>value);
export async function seedTemplate(client:Client,password:string|undefined){
 await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-template-v1'))");
 if((await client.query("SELECT id FROM foundation_audit WHERE company_id=$1 AND action='template.initialized' AND target='claim-template-v1'",[companyId])).rowCount)return 'already_initialized';
 if(!password||password.length<32||password.length>128)throw new Error('Supply a generated DEMO_PASSWORD of 32–128 characters.');
 if((await client.query('SELECT id FROM companies LIMIT 1')).rowCount)throw new Error('Template initialization requires an empty application database.');
 const credential=await hashPassword(password),team=fixtureId('team'),category=fixtureId('category'),center=fixtureId('center');
 await client.query("INSERT INTO companies(id,name,currency) VALUES($1,'Juniper Studio','EUR')",[companyId]);
 await client.query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,5000)',[companyId]);
 await client.query("INSERT INTO teams(id,company_id,name) VALUES($1,$2,'Client Services')",[team,companyId]);
 await client.query("INSERT INTO categories(id,company_id,name) VALUES($1,$2,'Client travel & meals')",[category,companyId]);
 await client.query("INSERT INTO cost_centers(id,company_id,name) VALUES($1,$2,'Studio Operations')",[center,companyId]);
 for(const person of people){
  await client.query('INSERT INTO auth_user(id,name,email,email_verified) VALUES($1,$2,$3,true)',[person.id,person.name,person.email]);
  await client.query("INSERT INTO auth_account(id,account_id,provider_id,user_id,password) VALUES($1,$2,'credential',$2,$3)",[fixtureId('credential:'+person.email),person.id,credential]);
  await client.query('INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,$4)',[person.memberId,companyId,person.id,person.role]);
  if(['manager','employee'].includes(person.role))await client.query('INSERT INTO team_members(company_id,team_id,member_id,manager) VALUES($1,$2,$3,$4)',[companyId,team,person.memberId,person.role==='manager']);
 }
 for(const [index,report]of reports.entries()){
  const owner=people[report.owner],revision=report.state==='draft'?0:1;
  await client.query("INSERT INTO expense_reports(id,company_id,owner_id,title,currency,state,revision) VALUES($1,$2,$3,$4,'EUR',$5,$6)",[report.id,companyId,owner.memberId,report.title,report.state,revision]);
  const date=`2026-11-${String(23+index).padStart(2,'0')}`,minor=String(Math.round(Number(report.amount)*100));
  await client.query("INSERT INTO expense_lines(id,company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,cost_center_id,original_amount,original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,rate,rate_scaled,entered_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'EUR',2,$11,'EUR',2,'1',1000000000000,$12)",[report.lineId,companyId,report.id,report.merchant,report.merchant.toLowerCase(),date,category,'Client planning and delivery',center,report.amount,minor,owner.id]);
  let bytes=await readFile(new URL('../tests/fixtures/'+report.receipt,import.meta.url));
  const mime=report.receipt.endsWith('.pdf')?'application/pdf':report.receipt.endsWith('.jpg')?'image/jpeg':'image/png';
  // Distinct fictional evidence per report avoids seeding duplicate-receipt flags.
  if(mime==='application/pdf'){const pdf=await PDFDocument.load(bytes,{updateMetadata:false});pdf.setTitle(report.title+' — fictional Claim receipt');bytes=Buffer.from(await pdf.save());}
  else bytes=await sharp(bytes).resize({width:1000+index}).toBuffer();
  await client.query('INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[report.receiptId,companyId,report.lineId,report.receipt,mime,bytes.length,createHash('sha256').update(bytes).digest('hex'),bytes,owner.id]);
  await client.query("INSERT INTO receipt_jobs(id,company_id,receipt_id,status,locale) VALUES($1,$2,$3,'queued','en-GB')",[fixtureId('ocr:'+index),companyId,report.receiptId]);
  if(revision){
   const line=(await client.query('SELECT l.*,c.name AS category_name,cc.name AS cost_center_name FROM expense_lines l JOIN categories c ON c.id=l.category_id JOIN cost_centers cc ON cc.id=l.cost_center_id WHERE l.id=$1',[report.lineId])).rows[0];
   const receipt=(await client.query('SELECT id,line_id,filename,mime,size,sha256 FROM receipts WHERE id=$1',[report.receiptId])).rows[0];
   const policy=(await client.query('SELECT version,receipt_threshold_minor FROM company_policy WHERE company_id=$1',[companyId])).rows[0];
   const snapshot={report:{id:report.id,title:report.title,owner_id:owner.memberId,currency:'EUR'},owner:{membership_id:owner.memberId,name:owner.name,email:owner.email},lines:[line],receipts:[receipt],policy,exceptions:[]};
   await client.query('INSERT INTO report_revisions(id,company_id,report_id,revision,snapshot,sha256,created_by) VALUES($1,$2,$3,1,$4,$5,$6)',[fixtureId('revision:'+index),companyId,report.id,JSON.stringify(snapshot),createHash('sha256').update(stableJson(snapshot)).digest('hex'),owner.id]);
   const managerDecision=['finance_review','approved'].includes(report.state)?'approved':report.state==='changes_requested'?'changes_requested':'pending';
   await client.query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id,decision,reason,decided_at) VALUES($1,$2,$3,1,'manager',$4,$5,$6,CASE WHEN $5='pending' THEN NULL ELSE now() END)",[fixtureId('manager-approval:'+index),companyId,report.id,people[1].memberId,managerDecision,managerDecision==='changes_requested'?'Please add the client project context.':null]);
   if(['finance_review','approved'].includes(report.state))await client.query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id,decision,decided_at) VALUES($1,$2,$3,1,'finance',$4,$5,CASE WHEN $5='pending' THEN NULL ELSE now() END)",[fixtureId('finance-approval:'+index),companyId,report.id,people[2].memberId,report.state==='approved'?'approved':'pending']);
  }
 }
 await client.query("INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,'template.initialized','claim-template-v1')",[fixtureId('initialized'),companyId,people[0].id]);
 return 'initialized';
}
async function main(){
 if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required.');
 const database=new URL(process.env.DATABASE_URL);
 const verification=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL===database.href&&['127.0.0.1','localhost','[::1]'].includes(database.hostname);
 if(process.argv.includes('--initial-publish')&&process.env.CLAIM_SAMPLE_DATA!=='1'&&!verification){
   console.info('Claim template: ready for company setup after migrations');
   return;
 }
 const client=new Client({connectionString:database.href});
 await client.connect();
 try {
   await client.query('BEGIN');
   const result=await seedTemplate(client,process.env.DEMO_PASSWORD);
   await client.query('COMMIT');
   console.info('Claim template: '+result);
 } catch(error) {
   await client.query('ROLLBACK');
   throw error;
 } finally { await client.end(); }
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Claim template initialization failed; no changes committed. Check generated credentials and migrations.');process.exitCode=1;});
