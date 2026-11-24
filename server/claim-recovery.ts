import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './transaction';
import { actor, boundedText, HttpError } from './http';

const tables=['company_policy','memberships','teams','team_members','categories','cost_centers','invitations','expense_reports','expense_lines','receipts','receipt_jobs','expense_exception_decisions','expense_line_edits','report_revisions','report_approvals','report_audit_links','report_comments','export_batches','foundation_audit','delivery_jobs','delivery_attempts','csv_import_batches','report_due_reminders'] as const;
type Table=typeof tables[number];type RecoveryRow=Record<string,unknown>;type Data=Record<Table,RecoveryRow[]>;
type ReceiptBytes={table:'receipts';id:string;sha256:string;bytes:number;base64:string};
type ReceiptSummary={table:'receipts';id:string;sha256:string;bytes:number};
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const ids=(rows:RecoveryRow[])=>rows.map(r=>String(r.id??r.report_id??r.company_id));
function byteText(value:unknown){return Buffer.isBuffer(value)?value.toString('base64'):Buffer.from(String(value).replace(/^\\x/,''),'hex').toString('base64');}
function object(value:unknown):RecoveryRow{return value&&typeof value==='object'&&!Array.isArray(value)?value as RecoveryRow:{ };}
function digestBytes(value:Buffer){return createHash('sha256').update(value).digest('hex');}

export async function backupCompany(request:Request){
 const a=await actor(request,['admin']);
 return transaction(async c=>{
  await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  const active=(await c.query("SELECT id FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND role='admin' AND active",[a.id,a.company_id,a.user_id])).rowCount;if(!active)throw new HttpError(403,'Administrator access is no longer active.');
  const data={} as Data;
  for(const table of tables){const where=table==='delivery_attempts'?'job_id IN (SELECT id FROM delivery_jobs WHERE company_id=$1)':'company_id=$1';data[table]=(await c.query(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE ${where} ORDER BY 1::text`,[a.company_id])).rows.map(r=>r.row);}
  const company=(await c.query('SELECT * FROM companies WHERE id=$1',[a.company_id])).rows[0];
  const receipts=(await c.query('SELECT id,original,sha256,size FROM receipts WHERE company_id=$1 ORDER BY id',[a.company_id])).rows;
  const manifests:ReceiptBytes[]=receipts.map(r=>{const bytes=Buffer.isBuffer(r.original)?r.original:Buffer.from(String(r.original).replace(/^\\x/,''),'hex');if(digestBytes(bytes)!==r.sha256||bytes.length!==Number(r.size))throw new HttpError(409,'A stored receipt failed its checksum.');return {table:'receipts',id:String(r.id),sha256:String(r.sha256),bytes:bytes.length,base64:bytes.toString('base64')};});
  for(const row of data.receipts){const manifest=manifests.find(x=>x.id===row.id);row.original_base64=manifest?.base64;delete row.original;}
  for(const row of data.export_batches){for(const key of ['csv_bytes','pdf_bytes']){const v=row[key];row[`${key}_base64`]=Buffer.isBuffer(v)?v.toString('base64'):byteText(v);delete row[key];}}
  const manifest:ReceiptSummary[]=manifests.map(m=>({table:m.table,id:m.id,sha256:m.sha256,bytes:m.bytes}));
  const payload={format:'claim-company-backup-v1',company,companyId:a.company_id,createdAt:new Date().toISOString(),tables:data,manifest,bytes:manifests};
  const serialized=JSON.stringify(payload);if(Buffer.byteLength(serialized)>64*1024*1024)throw new HttpError(413,'Backup exceeds 64 MB. Use the managed database backup service for larger recovery needs.');
  const checksum=sha(payload);await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,a.user_id,'recovery.exported',checksum]);
  return Response.json({...payload,sha256:checksum},{headers:{'Content-Disposition':`attachment; filename="claim-backup-${a.company_id}.json"`}});
 });
}

function maps(data:Data){const result:Record<string,Map<string,string>>={};for(const table of tables){result[table]=new Map();for(const id of ids(data[table]??[]))result[table].set(id,randomUUID());}return result;}
function mapped(m:Record<string,Map<string,string>>,table:string,value:unknown){return value===null||value===undefined?value:m[table]?.get(String(value))??value;}
function rewrite(table:Table,row:RecoveryRow,newCompany:string,m:Record<string,Map<string,string>>){
 const v:RecoveryRow={...row};if('company_id'in v)v.company_id=newCompany;if('id'in v)v.id=m[table].get(String(v.id));
 const refs:Record<Table,Record<string,string>>={
  company_policy:{company_id:'companies'},memberships:{},teams:{},team_members:{team_id:'teams',member_id:'memberships'},categories:{},cost_centers:{},invitations:{team_id:'teams',invited_by:'memberships'},expense_reports:{owner_id:'memberships'},expense_lines:{report_id:'expense_reports',category_id:'categories',cost_center_id:'cost_centers'},receipts:{line_id:'expense_lines'},receipt_jobs:{receipt_id:'receipts'},expense_exception_decisions:{line_id:'expense_lines',actor_id:'memberships'},expense_line_edits:{line_id:'expense_lines'},report_revisions:{report_id:'expense_reports',supersedes_id:'report_revisions'},report_approvals:{report_id:'expense_reports',approver_id:'memberships'},report_audit_links:{report_id:'expense_reports'},report_comments:{report_id:'expense_reports',author_id:'memberships'},export_batches:{},foundation_audit:{},delivery_jobs:{},delivery_attempts:{job_id:'delivery_jobs'},csv_import_batches:{created_by:'memberships'},report_due_reminders:{report_id:'expense_reports'}
 };
 for(const [key,target] of Object.entries(refs[table]))if(key in v)v[key]=mapped(m,target,v[key]);
 if(table==='invitations'){v.token_hash=createHash('sha256').update(randomBytes(32)).digest('hex');v.revoked_at=new Date().toISOString();}
 if(table==='report_revisions'&&v.snapshot){const s=object(v.snapshot);if(s.report){const report=object(s.report);report.id=mapped(m,'expense_reports',report.id);report.owner_id=mapped(m,'memberships',report.owner_id);s.report=report;}if(s.policy){const policy=object(s.policy);policy.company_id=newCompany;s.policy=policy;}if(Array.isArray(s.lines))s.lines=s.lines.map(value=>{const line=object(value);line.id=mapped(m,'expense_lines',line.id);line.company_id=newCompany;line.report_id=mapped(m,'expense_reports',line.report_id);line.category_id=mapped(m,'categories',line.category_id);line.cost_center_id=mapped(m,'cost_centers',line.cost_center_id);return line;});if(Array.isArray(s.receipts))s.receipts=s.receipts.map(value=>{const receipt=object(value);receipt.id=mapped(m,'receipts',receipt.id);receipt.company_id=newCompany;receipt.line_id=mapped(m,'expense_lines',receipt.line_id);return receipt;});if(Array.isArray(s.exceptions))s.exceptions=s.exceptions.map(value=>{const exception=object(value);exception.lineId=mapped(m,'expense_lines',exception.lineId);return exception;});v.snapshot=s;}
 if(table==='export_batches'&&Array.isArray(v.report_revision_ids))v.report_revision_ids=(v.report_revision_ids as unknown[]).map(value=>{const revision=object(value);return {...revision,reportId:mapped(m,'expense_reports',revision.reportId),revisionId:mapped(m,'report_revisions',revision.revisionId)};});
 if(table==='delivery_jobs'){v.status='cancelled';v.event_key=`restored:${newCompany}:${v.id}`;}
 return v;
}
async function insertRow(c:PoolClient,table:Table,row:RecoveryRow){
 const v:RecoveryRow={...row};if(table==='report_revisions')v.supersedes_id=null;if(table==='export_batches'&&Array.isArray(v.report_revision_ids))v.report_revision_ids=JSON.stringify(v.report_revision_ids);if(table==='receipts'){v.original=Buffer.from(String(v.original_base64??''),'base64');delete v.original_base64;}
 if(table==='export_batches'){for(const k of ['csv_bytes','pdf_bytes']){v[k]=Buffer.from(String(v[`${k}_base64`]??''),'base64');delete v[`${k}_base64`];}}
 delete v.created_at; // preserving times is not required for integrity; DB assigns local restore time.
 const keys=Object.keys(v);try{await c.query(`INSERT INTO "${table}" (${keys.map(k=>`"${k}"`).join(',')}) VALUES (${keys.map((_,i)=>`$${i+1}`).join(',')})`,keys.map(k=>v[k]));}catch(e){throw new Error(`Recovery insert failed for ${table}: ${(e as Error).message}`);}
}
export async function restoreCompany(request:Request){
 const a=await actor(request,['admin']);let raw:string;try{raw=await boundedText(request,80*1024*1024); }catch(e){throw e;}
 let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw new HttpError(400,'Provide a valid Claim backup JSON file.');}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new HttpError(400,'Provide a valid Claim backup JSON file.');
 const backup=parsed as RecoveryRow,supplied=backup.sha256;delete backup.sha256;if(backup.format!=='claim-company-backup-v1'||sha(backup)!==supplied)throw new HttpError(400,'Backup checksum is invalid.');
 if(backup.companyId!==a.company_id)throw new HttpError(403,'Restore a backup created for the currently selected company.');
 const data=backup.tables as Data;if(!data||tables.some(t=>!Array.isArray(data[t])))throw new HttpError(400,'Backup is missing company tables.');
 if(!Array.isArray(backup.bytes)||backup.bytes.length!==data.receipts.length||!Array.isArray(backup.manifest)||backup.manifest.length!==data.receipts.length)throw new HttpError(400,'Backup receipt manifest is incomplete.');
 const byteRows=backup.bytes as ReceiptBytes[],summaryRows=backup.manifest as ReceiptSummary[];
 const receiptManifest=new Map<string,ReceiptBytes>(byteRows.map(r=>[String(r.id),r]));if(receiptManifest.size!==data.receipts.length)throw new HttpError(400,'Backup receipt manifest contains duplicate IDs.');
 const manifestById=new Map<string,ReceiptSummary>(summaryRows.map(r=>[String(r.id),r]));
 for(const r of data.receipts){const manifest=receiptManifest.get(String(r.id)),summary=manifestById.get(String(r.id));if(!manifest||!summary||!r.original_base64)throw new HttpError(400,'Backup is missing receipt bytes.');const b=Buffer.from(String(r.original_base64),'base64');if(digestBytes(b)!==manifest.sha256||manifest.sha256!==summary.sha256||manifest.table!=='receipts'||manifest.bytes!==summary.bytes||summary.bytes!==Number(r.size)||manifest.sha256!==r.sha256||b.length!==manifest.bytes||b.length!==Number(r.size))throw new HttpError(400,'Receipt SHA256 verification failed.');}
 const companyId=randomUUID(),m=maps(data),restoredCounts:Record<string,number>={},sourceTotal=data.expense_lines.reduce((n,row)=>n+BigInt(String(row.company_minor??0)),0n).toString();
 await transaction(async c=>{
  await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[a.company_id]);
  const active=(await c.query("SELECT id FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND role='admin' AND active FOR SHARE",[a.id,a.company_id,a.user_id])).rowCount;if(!active)throw new HttpError(403,'Administrator access is no longer active.');
  const source=(await c.query('SELECT name,currency FROM companies WHERE id=$1',[a.company_id])).rows[0];if(!source)throw new HttpError(404,'Current company no longer exists.');
  const sourceCompany=object(backup.company);
  await c.query('INSERT INTO companies(id,name,currency) VALUES($1,$2,$3)',[companyId,`${String(sourceCompany.name??source.name).slice(0,110)} (restored)`,sourceCompany.currency??source.currency]);
  for(const table of tables){const rows=data[table]??[];for(const original of rows){const row=rewrite(table,original,companyId,m);await insertRow(c,table,row);}restoredCounts[table]=rows.length;}
  for(const original of data.report_revisions)if(original.supersedes_id)await c.query('UPDATE report_revisions SET supersedes_id=$1 WHERE company_id=$2 AND id=$3',[m.report_revisions.get(String(original.supersedes_id)),companyId,m.report_revisions.get(String(original.id))]);
  for(const table of tables){const condition=table==='delivery_attempts'?"job_id IN (SELECT id FROM delivery_jobs WHERE company_id=$1)":'company_id=$1';const count=Number((await c.query(`SELECT count(*)::int AS n FROM "${table}" WHERE ${condition}`,[companyId])).rows[0].n);if(count!==data[table].length)throw new HttpError(409,`Restored ${table} row count does not match the backup.`);}
  const check=(await c.query('SELECT COALESCE(sum(company_minor),0)::text AS total FROM expense_lines WHERE company_id=$1',[companyId])).rows[0];if(check.total!==sourceTotal)throw new HttpError(409,'Restored report totals do not match the backup.');
  for(const row of data.receipts){const restored=(await c.query('SELECT original,sha256,size FROM receipts WHERE company_id=$1 AND id=$2',[companyId,m.receipts.get(String(row.id))])).rows[0],bytes=Buffer.from(restored.original);if(digestBytes(bytes)!==restored.sha256||bytes.length!==Number(restored.size))throw new HttpError(409,'Restored receipt SHA256 verification failed.');}
  await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,a.user_id,'recovery.restored',companyId]);
  await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),companyId,a.user_id,'recovery.restored.from',String(backup.companyId)]);
 });
 return Response.json({restored:true,companyId,counts:restoredCounts,totalMinor:sourceTotal,receiptSha256Verified:data.receipts.length,sourceCompanyUnchanged:true});
}
