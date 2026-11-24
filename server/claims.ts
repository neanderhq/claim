import { randomUUID, createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { actor, HttpError, jsonBody, text, uuid, sameOrigin, limit, type Actor } from './http';
import { transaction } from './transaction';
import { appOrigin } from './config';
import { amountMinor, convertExpense, exponent, rateScaled, calendarDate, normalizeMerchant } from '../lib/expense-money';
import { inspectReceipt, receiptBody } from './receipts';
type Row=Record<string,unknown>;
async function claimActor(request:Request) {
  const a=await actor(request);
  if(request.method==='GET'){
    const origin=request.headers.get('origin');
    if(origin) sameOrigin(request);
    else {
      const referer=request.headers.get('referer');
      if(request.headers.get('sec-fetch-site')!=='same-origin' || !referer || new URL(referer).origin!==appOrigin())throw new HttpError(403,'Open this receipt or report from Claim.');
    }
    await limit(`claim-read:${a.id}`,120);
  }
  return a;
}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const visibility=`(r.owner_id=$3 OR $4 IN ('admin','finance') OR ($4='manager' AND EXISTS (SELECT 1 FROM team_members mine JOIN team_members theirs ON theirs.company_id=mine.company_id AND theirs.team_id=mine.team_id JOIN teams t ON t.company_id=mine.company_id AND t.id=mine.team_id WHERE mine.company_id=r.company_id AND mine.member_id=$3 AND mine.manager AND theirs.member_id=r.owner_id AND t.active)))`;
async function current(c:PoolClient,a:Actor){const found=await c.query('SELECT role FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND active',[a.id,a.company_id,a.user_id]);if(!found.rowCount)throw new HttpError(403,'Company access is no longer active.');return {...a,role:found.rows[0].role} as Actor;}
async function companyLock(c:PoolClient,a:Actor){await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[a.company_id]);return current(c,a);}
export async function scopedReport(c:PoolClient,a:Actor,id:string,edit=false) {
  const result=await c.query(`SELECT r.* FROM expense_reports r WHERE r.company_id=$1 AND r.id=$2 AND ${visibility}`,[a.company_id,id,a.id,a.role]);
  const report=result.rows[0];if(!report)throw new HttpError(404,'Report not found.');
  if(edit && (report.owner_id!==a.id || report.state!=='draft'))throw new HttpError(403,'Only the owner can edit a draft report.');
  return report;
}
function version(report:Row,value:unknown){if(report.version!==value)throw new HttpError(409,'Report changed. Reload before saving.');}
async function bump(c:PoolClient,id:string){await c.query('UPDATE expense_reports SET version=version+1,updated_at=now() WHERE id=$1',[id]);}
async function audit(c:PoolClient,a:Actor,action:string,target:string){await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,a.user_id,action,target]);}
function optionalText(value:unknown,label:string,max=500){if(value===undefined||value==='')return '';return text(value,label,max);}
function date(value:unknown){try{return calendarDate(value);}catch(e){throw new HttpError(400,(e as Error).message);}}
function money(body:Row,company:string) {
  try{
    const currency=typeof body.currency==='string'?body.currency:company,originalExponent=exponent(currency),companyExponent=exponent(company);
    const minor=body.amount===undefined||body.amount===''?null:amountMinor(text(body.amount,'Amount',40),currency);
    const rate=currency===company?'1':body.rate===undefined||body.rate===''?null:text(body.rate,'Rate',40);
    const scaled=rate===null?null:rateScaled(rate),rateDate=currency===company?null:date(body.rateDate);
    const companyMinor=minor===null||rate===null||(currency!==company&&!rateDate)?null:convertExpense(minor,rate,currency,company);
    return {currency,originalExponent,companyExponent,minor:minor?.toString()??null,rate,scaled:scaled?.toString()??null,rateDate,companyMinor:companyMinor?.toString()??null};
  }catch(e){if(e instanceof HttpError)throw e;throw new HttpError(400,(e as Error).message);}
}
export type Exception={lineId:string;type:string;severity:'block'|'warning';message:string;evidence:string;overridable:boolean;decision?:Row};
async function exceptions(c:PoolClient,a:Actor,report:Row,lines:Row[],receipts:Row[]) {
  const policy=(await c.query('SELECT receipt_threshold_minor,version FROM company_policy WHERE company_id=$1',[a.company_id])).rows[0];
  const decisions=(await c.query('SELECT * FROM expense_exception_decisions WHERE company_id=$1 AND line_id IN (SELECT id FROM expense_lines WHERE report_id=$2 AND company_id=$1) ORDER BY created_at DESC',[a.company_id,report.id])).rows;
  const result:Exception[]=[];
  for(const line of lines){
    function add(type:string,message:string,severity:'block'|'warning',overridable:boolean,details:unknown){const evidence=digest({line,receipts:receipts.filter(r=>r.line_id===line.id).map(r=>[r.id,r.sha256]),policy,details});result.push({lineId:String(line.id),type,severity,message,overridable,evidence,decision:decisions.find(d=>d.line_id===line.id&&d.type===type&&d.evidence===evidence)});}
    const missing=['merchant','expense_date','category_id','purpose'].filter(k=>!line[k]);
    if(line.original_minor===null||BigInt(String(line.original_minor))<=0n)missing.push('positive amount');
    if(line.company_minor===null)missing.push('exchange rate and rate date');
    if(missing.length)add('missing_fields',`Complete: ${missing.join(', ')}.`,'block',false,missing);
    const category=(await c.query('SELECT threshold_minor FROM categories WHERE company_id=$1 AND id=$2',[a.company_id,line.category_id])).rows[0];
    if(line.company_minor!==null){
      if(!receipts.some(r=>r.line_id===line.id)&&BigInt(String(line.company_minor))>=BigInt(policy.receipt_threshold_minor))add('missing_receipt','A receipt is required at or above the company threshold.','block',true,policy);
      if(category?.threshold_minor!==null&&category?.threshold_minor!==undefined&&BigInt(String(line.company_minor))>BigInt(category.threshold_minor))add('category_threshold','Amount exceeds the category review threshold.','block',true,category);
      if(line.normalized_merchant&&line.expense_date){
        const matches=await c.query('SELECT l.id FROM expense_lines l JOIN expense_reports r ON r.company_id=l.company_id AND r.id=l.report_id WHERE l.company_id=$1 AND r.owner_id=$2 AND l.id<>$3 AND l.normalized_merchant=$4 AND l.expense_date=$5 AND l.company_minor=$6 ORDER BY l.id',[a.company_id,report.owner_id,line.id,line.normalized_merchant,line.expense_date,line.company_minor]);
        if(matches.rowCount)add('possible_duplicate','Another expense by this employee has the same merchant, date and company amount. Review both; neither has been deleted.','warning',true,matches.rows);
      }
    }
    const hashes=receipts.filter(r=>r.line_id===line.id).map(r=>r.sha256);
    if(hashes.length){const matches=await c.query('SELECT DISTINCT other.id FROM receipts own JOIN receipts other ON other.company_id=own.company_id AND other.sha256=own.sha256 AND other.id<>own.id WHERE own.company_id=$1 AND own.line_id=$2 ORDER BY other.id',[a.company_id,line.id]);if(matches.rowCount)add('identical_receipt','Identical receipt bytes already exist in this company. Manager or finance review with a reason is required.','block',true,matches.rows);}
  }
  return {exceptions:result,history:decisions};
}
async function details(c:PoolClient,a:Actor,report:Row){
  const lines=(await c.query('SELECT * FROM expense_lines WHERE company_id=$1 AND report_id=$2 ORDER BY id',[a.company_id,report.id])).rows;
  const receipts=(await c.query('SELECT r.id,r.line_id,r.filename,r.mime,r.size,r.sha256,j.id AS job_id,j.status,j.attempts,j.result,j.last_error,j.locale FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id LEFT JOIN receipt_jobs j ON j.company_id=r.company_id AND j.receipt_id=r.id WHERE r.company_id=$1 AND l.report_id=$2 ORDER BY r.created_at',[a.company_id,report.id])).rows;
  const review=await exceptions(c,a,report,lines,receipts);
  return {report,lines,receipts,...review,totalMinor:lines.reduce((n,l)=>n+BigInt(l.company_minor??'0'),0n).toString(),totalIncomplete:lines.some(l=>l.company_minor===null),canEdit:report.owner_id===a.id&&report.state==='draft',canOverride:report.owner_id!==a.id&&['manager','finance'].includes(a.role)};
}
export async function listReports(request:Request){
  const a=await claimActor(request);const id=new URL(request.url).searchParams.get('id');
  return transaction(async c=>{
    const member=await current(c,a);
    if(id)return Response.json(await details(c,member,await scopedReport(c,member,uuid(id))));
    const page=Number(new URL(request.url).searchParams.get('page')??'0');if(!Number.isSafeInteger(page)||page<0||page>100000)throw new HttpError(400,'Invalid report page.');
    const reports=(await c.query(`SELECT r.*,COALESCE((SELECT sum(l.company_minor)::text FROM expense_lines l WHERE l.company_id=r.company_id AND l.report_id=r.id),'0') AS total_minor FROM expense_reports r WHERE r.company_id=$1 AND ${visibility.replaceAll('$3','$2').replaceAll('$4','$3')} ORDER BY r.updated_at DESC,r.id LIMIT 50 OFFSET $4`,[member.company_id,member.id,member.role,page*50])).rows;
    const categories=(await c.query('SELECT id,name,threshold_minor FROM categories WHERE company_id=$1 AND active ORDER BY name',[a.company_id])).rows;
    const costCenters=(await c.query('SELECT id,name FROM cost_centers WHERE company_id=$1 AND active ORDER BY name',[a.company_id])).rows;
    const company=(await c.query('SELECT name,currency FROM companies WHERE id=$1',[a.company_id])).rows[0];
    return Response.json({reports,categories,costCenters,company,page});
  });
}
export async function mutateReport(request:Request){
  const initial=await claimActor(request),body=await jsonBody(request);
  return transaction(async c=>{
    const a=await companyLock(c,initial);
    if(body.action==='create'){
      const id=randomUUID(),company=(await c.query('SELECT currency FROM companies WHERE id=$1',[a.company_id])).rows[0];
      await c.query('INSERT INTO expense_reports(id,company_id,owner_id,title,currency) VALUES($1,$2,$3,$4,$5)',[id,a.company_id,a.id,text(body.title,'Report title',160),company.currency]);
      await audit(c,a,'report.created',id);return Response.json({id},{status:201});
    }
    const report=await scopedReport(c,a,uuid(body.reportId),body.action!=='override');version(report,body.version);
    if(body.action==='override'){
      if(report.owner_id===a.id||!['manager','finance'].includes(a.role))throw new HttpError(403,'A different authorized manager or finance reviewer must decide.');
      const view=await details(c,a,report),item=view.exceptions.find(e=>e.lineId===body.lineId&&e.type===body.type&&e.evidence===body.evidence);
      if(!item||!item.overridable)throw new HttpError(409,'Exception evidence changed or cannot be overridden. Reload the report.');
      await c.query('INSERT INTO expense_exception_decisions(id,company_id,line_id,type,evidence,reason,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),a.company_id,item.lineId,item.type,item.evidence,text(body.reason,'Override reason',2000),a.id]);
      await audit(c,a,'exception.overridden',item.lineId);return Response.json({saved:true});
    }
    if(body.action==='title')await c.query('UPDATE expense_reports SET title=$1 WHERE company_id=$2 AND id=$3',[text(body.title,'Report title',160),a.company_id,report.id]);
    else if(body.action==='line'){
      const id=body.lineId?uuid(body.lineId):randomUUID();
      if(body.lineId&&!(await c.query('SELECT id FROM expense_lines WHERE id=$1 AND company_id=$2 AND report_id=$3',[id,a.company_id,report.id])).rowCount)throw new HttpError(404,'Line not found.');
      if(!body.lineId&&(await c.query('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2',[a.company_id,report.id])).rowCount!>=100)throw new HttpError(400,'Use at most 100 lines per report.');
      const category=body.categoryId?uuid(body.categoryId):null,costCenter=body.costCenterId?uuid(body.costCenterId):null;
      for(const [table,value]of [['categories',category],['cost_centers',costCenter]])if(value&&!(await c.query(`SELECT id FROM ${table} WHERE company_id=$1 AND id=$2 AND active`,[a.company_id,value])).rowCount)throw new HttpError(404,'Active category or cost center not found in this company.');
      if(body.billable!==undefined&&typeof body.billable!=='boolean')throw new HttpError(400,'Billable must be true or false.');
      const m=money(body,report.currency),merchant=optionalText(body.merchant,'Merchant',160);
      const values=[id,a.company_id,report.id,merchant,normalizeMerchant(merchant),date(body.expenseDate),category,optionalText(body.purpose,'Business purpose',2000),body.billable??false,costCenter,optionalText(body.notes,'Notes',4000),m.minor,m.currency,m.originalExponent,m.companyMinor,report.currency,m.companyExponent,m.rate,m.scaled,m.rateDate,a.user_id,body.amount===undefined||body.amount===''?null:body.amount];
      await c.query(`INSERT INTO expense_lines(id,company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,billable,cost_center_id,notes,original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,rate,rate_scaled,rate_date,entered_by,original_amount,edited_fields) VALUES(${values.map((_,i)=>'$'+(i+1)).join(',')},'{}') ON CONFLICT(id) DO UPDATE SET merchant=EXCLUDED.merchant,normalized_merchant=EXCLUDED.normalized_merchant,expense_date=EXCLUDED.expense_date,category_id=EXCLUDED.category_id,purpose=EXCLUDED.purpose,billable=EXCLUDED.billable,cost_center_id=EXCLUDED.cost_center_id,notes=EXCLUDED.notes,original_minor=EXCLUDED.original_minor,original_currency=EXCLUDED.original_currency,original_exponent=EXCLUDED.original_exponent,company_minor=EXCLUDED.company_minor,rate=EXCLUDED.rate,rate_scaled=EXCLUDED.rate_scaled,rate_date=EXCLUDED.rate_date,entered_by=EXCLUDED.entered_by,original_amount=EXCLUDED.original_amount,updated_at=now()`,values);
      const confirmed=JSON.stringify({merchant,expenseDate:date(body.expenseDate),amount:body.amount??'',currency:m.currency,actor:a.user_id,at:new Date().toISOString()});
      await c.query('UPDATE expense_lines SET edited_fields=$1 WHERE id=$2 AND company_id=$3',[confirmed,id,a.company_id]);
      await c.query('INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,id,a.user_id,JSON.stringify(body)]);
    }else throw new HttpError(400,'Unknown report action.');
    await bump(c,report.id);await audit(c,a,'report.'+body.action,report.id);return Response.json({saved:true});
  });
}
export async function uploadReceipt(request:Request,reportId:string){
  const initial=await claimActor(request),lineId=uuid(new URL(request.url).searchParams.get('lineId'));
  // Authorize before consuming/decoding a potentially expensive upload.
  await transaction(async c=>{const a=await current(c,initial);await scopedReport(c,a,uuid(reportId),true);if(!(await c.query('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND id=$3',[a.company_id,reportId,lineId])).rowCount)throw new HttpError(404,'Line not found.');});
  let filename:string;try{filename=decodeURIComponent(request.headers.get('x-claim-filename')??'');}catch{throw new HttpError(400,'Invalid filename.');}
  filename=text(filename,'Filename',200).replace(/[\r\n/\\]/g,'_');
  const mime=request.headers.get('content-type')??'',bytes=await receiptBody(request),file=await inspectReceipt(bytes,mime,filename);
  const locale=request.headers.get('x-claim-locale')??'en-GB';if(!['en-GB','en-US','it-IT','de-DE'].includes(locale))throw new HttpError(400,'Choose a supported receipt date locale.');
  return transaction(async c=>{
    const a=await companyLock(c,initial),report=await scopedReport(c,a,reportId,true);
    const expected=Number(request.headers.get('x-claim-version'));version(report,expected);
    const id=randomUUID();
    await c.query('INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,a.company_id,lineId,filename,mime,file.size,file.sha256,bytes,a.user_id]);
    await c.query('INSERT INTO receipt_jobs(id,company_id,receipt_id,locale) VALUES($1,$2,$3,$4)',[randomUUID(),a.company_id,id,locale]);
    await bump(c,reportId);await audit(c,a,'receipt.uploaded',id);return Response.json({id,status:'queued',sha256:file.sha256},{status:201});
  });
}
export async function accessReceipt(request:Request,id:string,retry=false){
  const initial=await claimActor(request);if(retry)await jsonBody(request);
  return transaction(async c=>{
    const a=retry?await companyLock(c,initial):await current(c,initial);
    const row=(await c.query('SELECT r.*,l.report_id FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.company_id=$1 AND r.id=$2',[a.company_id,uuid(id)])).rows[0];
    if(!row)throw new HttpError(404,'Receipt not found.');await scopedReport(c,a,row.report_id,retry);
    if(retry){const changed=await c.query("UPDATE receipt_jobs SET status='queued',next_at=now(),last_error=NULL WHERE receipt_id=$1 AND company_id=$2 AND status IN ('failed','uncertain') AND attempts<3 RETURNING id",[id,a.company_id]);if(!changed.rowCount)throw new HttpError(409,'Only failed or uncertain OCR below three attempts can retry. Manual entry is always available.');return Response.json({queued:true});}
    return new Response(row.original,{headers:{'Content-Type':row.mime,'Content-Length':String(row.size),'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Cache-Control':'private, no-store'}});
  });
}
