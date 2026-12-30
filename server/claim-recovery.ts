import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient, QueryResultRow } from 'pg';
import { BackupCheckoutUnavailable, CommitUnconfirmed, transaction } from './transaction';
import { actor, boundedText, HttpError, type Actor } from './http';
import { LOGO_BYTES } from '../lib/logo';
import { newLogoVersion } from './logo';
import { stableJson } from '../lib/expense-money';
import { currentDecisionIds as findCurrentDecisionIds, expenseEditTextLimits, refreshExceptionEvidenceForDecisions } from './claims';

const tables=['company_policy','memberships','teams','team_members','categories','cost_centers','invitations','expense_reports','expense_lines','receipts','receipt_jobs','expense_exception_decisions','expense_line_edits','report_revisions','report_approvals','report_audit_links','report_comments','report_comment_history','export_batches','foundation_audit','delivery_jobs','delivery_attempts','csv_import_batches','report_due_reminders'] as const;
type Table=typeof tables[number];type RecoveryRow=Record<string,unknown>;type Data=Record<Table,RecoveryRow[]>;
type ReceiptBytes={table:'receipts';id:string;sha256:string;bytes:number;base64:string};
type ReceiptSummary={table:'receipts';id:string;sha256:string;bytes:number};
function signingKey(){const value=process.env.BACKUP_SIGNING_KEY;if(!value||value.length<32)throw new HttpError(503,'BACKUP_SIGNING_KEY must contain at least 32 characters.');return value;}
const sign=(v:unknown)=>createHmac('sha256',signingKey()).update(JSON.stringify(v)).digest('hex');
const ids=(rows:RecoveryRow[])=>rows.map(r=>String(r.id??r.report_id??r.company_id));
function object(value:unknown):RecoveryRow{return value&&typeof value==='object'&&!Array.isArray(value)?value as RecoveryRow:{ };}
function digestBytes(value:Buffer){return createHash('sha256').update(value).digest('hex');}

const backupBudget=64*1024*1024;
const maxConcurrentBackups=2;
const backupIdleMs=30_000;
const backupDownloadMs=120_000;
const backupStagingMs=30_000;
const backupStatementMs=10_000;
const backupLeaseMs=backupStagingMs+backupDownloadMs+backupStatementMs;
const backupAdmissionLock="SELECT pg_advisory_xact_lock(hashtext('claim-backup-admission'))";
const restoreRequestMs=120_000;
const restoreStatementMs=10_000;
const restoreCommitAcknowledgementMs=restoreStatementMs+5_000;
const backupChunkCharacters=64*1024;
const smallRowBytes=128*1024;
const maxReceiptBatchBytes=10_000_000;
const maxReceiptBatchRows=128;
// Older user edits contain the request body. Project its audit fields in PostgreSQL
// before measuring the row. OCR edits already use a separate provenance format.
const expenseEditFields=Object.entries(expenseEditTextLimits).map(([field,max])=>`('${field}',${max})`).join(',');
const expenseEditColumns=`id,company_id,line_id,actor_id,created_at,source,receipt_id,field,confidence,state,
 CASE WHEN source='user' THEN COALESCE((
   SELECT jsonb_object_agg(field_name, "values" -> field_name)
   FROM (VALUES ${expenseEditFields},('billable',NULL)) AS allowed(field_name,max_length)
   WHERE CASE jsonb_typeof("values" -> field_name)
     WHEN 'string' THEN length("values" ->> field_name) <= max_length
     WHEN 'boolean' THEN max_length IS NULL
     WHEN 'null' THEN max_length IS NOT NULL
     ELSE false
   END
 ),'{}'::jsonb) || CASE WHEN "values" -> 'action' = '"line"'::jsonb THEN (
   -- Read the report currency rather than the current line currency, which may have changed.
   SELECT CASE
     WHEN jsonb_typeof(expense_line_edits."values" -> 'currency') IS DISTINCT FROM 'string'
       OR expense_line_edits."values" -> 'currency' = to_jsonb(report.currency)
       THEN jsonb_build_object('currency', report.currency, 'rate', '1', 'rateDate', NULL)
     WHEN NULLIF(expense_line_edits."values" ->> 'rate', '') IS NULL
       THEN jsonb_build_object('rate', NULL, 'rateDate', NULL)
     ELSE '{}'::jsonb
   END
   FROM expense_lines line
   JOIN expense_reports report ON report.company_id=line.company_id AND report.id=line.report_id
   WHERE line.company_id=expense_line_edits.company_id AND line.id=expense_line_edits.line_id
 ) ELSE '{}'::jsonb END ELSE "values" END AS "values"`;
function backupTooLarge(){
 return new HttpError(413,'Backup exceeds 64 MB. Use the managed database backup service for larger recovery needs.');
}

// Stage bounded JSON fragments in the same snapshot as the size check and binary reads.
export async function stageCompanyBackup(c:PoolClient,a:Actor,signal?:AbortSignal,
 onCancellation?:()=>void){
 signal?.throwIfAborted();
 await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
 signal?.throwIfAborted();
 if(!signal)return collectCompanyBackup(c,a);
 await c.query(`SET LOCAL statement_timeout='${backupStatementMs}ms'`);
 signal.throwIfAborted();
 const cancel=()=>onCancellation?.();
 signal.addEventListener('abort',cancel,{once:true});
 try {
  return await collectCompanyBackup(c,a,signal);
 } finally {
  signal.removeEventListener('abort',cancel);
 }
}

async function collectCompanyBackup(c:PoolClient,a:Actor,signal?:AbortSignal){
 const read=<R extends QueryResultRow>(text:string,values?:unknown[])=>{
  signal?.throwIfAborted();
  return c.query<R>(text,values);
 };
 const tenant=[a.company_id];
 const active=(await read("SELECT id FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND role='admin' AND active",[a.id,a.company_id,a.user_id])).rowCount;
 if(!active)throw new HttpError(403,'Administrator access is no longer active.');

 // Count base64 bytes with padding for each file. Receipt size is constrained in PostgreSQL.
 const projection=await read<{bytes:string}>(`SELECT
   (SELECT COALESCE(sum(4 * ((size::bigint + 2) / 3)), 0) FROM receipts WHERE company_id=$1) +
   (SELECT COALESCE(sum(4 * ((octet_length(csv_bytes)::bigint + 2) / 3 +
                            (octet_length(pdf_bytes)::bigint + 2) / 3)), 0)
    FROM export_batches WHERE company_id=$1) AS bytes`,tenant);
 const signatureBytes=Buffer.byteLength(',"signature":""}')+64;
 let projectedBytes=Number(projection.rows[0].bytes)+signatureBytes;
 // Allow bounded slack for PostgreSQL formatting, then charge the actual encoded bytes.
 const remainingRowBytes=()=>backupBudget-projectedBytes+smallRowBytes;
 const chunks:string[]=[];
 function append(chunk:string){
  projectedBytes+=Buffer.byteLength(chunk);
  if(projectedBytes>backupBudget)throw backupTooLarge();
  chunks.push(chunk);
 }
 append('{"format":"claim-company-backup-v1"');
 const {rows:[companyResult]}=await read<{row:RecoveryRow|null}>(`SELECT
   CASE WHEN octet_length(convert_to(to_jsonb(t)::text,'UTF8')) <= $2 THEN to_jsonb(t) END AS row
   FROM companies t WHERE id=$1`,[a.company_id,remainingRowBytes()]);
 if(!companyResult)throw new HttpError(404,'Current company no longer exists.');
 const company=companyResult.row;
 if(company===null)throw backupTooLarge();
 append(`,"company":${JSON.stringify(company)},"companyId":${JSON.stringify(a.company_id)},"createdAt":${JSON.stringify(new Date().toISOString())},"tables":{`);

 const manifest:ReceiptSummary[]=[];
 let hasExceptionDecisions=false;
 const exportSlots:{id:string;csv:number;pdf:number}[]=[];
 const csvField=',"csv_bytes_base64":"';
 const pdfField='","pdf_bytes_base64":"';
 for(const [tableIndex,table] of tables.entries()){
  // Project binary-free rows before converting to JSON.
  const columns=table==='receipts'?'id,company_id,line_id,filename,mime,size,sha256,uploaded_by,created_at'
   :table==='export_batches'?'id,company_id,version,created_by,created_at,report_revision_ids,csv_sha256,pdf_sha256'
   :table==='csv_import_batches'?"id,company_id,created_by,import_type,idempotency_key,sha256,''::text AS csv,status,result,created_at,applied_at"
   :table==='expense_line_edits'?expenseEditColumns:'*';
  const where=table==='delivery_attempts'?'job_id IN (SELECT id FROM delivery_jobs WHERE company_id=$1)'
   :table==='csv_import_batches'?"company_id=$1 AND status='applied'":'company_id=$1';
  append(`${tableIndex?',':''}"${table}":[`);
  const order=table==='receipts'?'ORDER BY t.id ':'';
  // A metadata fetch returns at most 32 rows of 128 KiB each. Fetch larger
  // rows individually by their immutable tuple locations in this snapshot.
  const projectedRow="(to_jsonb(t) - 'backup_tuple')";
  await read(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT t.backup_tuple::text AS tuple,
    CASE WHEN octet_length(convert_to(${projectedRow}::text,'UTF8')) <= $2 THEN ${projectedRow} END AS row
    FROM (SELECT ${columns},ctid AS backup_tuple FROM "${table}" WHERE ${where}) t ${order}`,[a.company_id,smallRowBytes]);
  let first=true;
  while(true){
   const {rows}=await read<{row:RecoveryRow|null;tuple:string}>('FETCH FORWARD 32 FROM backup_rows');
   if(!rows.length)break;
   for(const result of rows){
    let {row}=result;
    if(row===null){
     const {rows:[large]}=await read<{row:RecoveryRow|null}>(`SELECT
       CASE WHEN octet_length(convert_to(to_jsonb(t)::text,'UTF8')) <= $3 THEN to_jsonb(t) END AS row
       FROM (SELECT ${columns} FROM "${table}" WHERE ${where} AND ctid=$2::tid) t`,[a.company_id,result.tuple,remainingRowBytes()]);
     row=large?.row??null;
     if(row===null)throw backupTooLarge();
    }
    if(!first)append(',');
    first=false;
    if(table==='export_batches'){
     // Reserve space in the output sequence for files already counted in the projection.
     append(JSON.stringify(row).slice(0,-1)+csvField);
     const csv=chunks.push('')-1;
     append(pdfField);
     const pdf=chunks.push('')-1;
     append('"}');
     exportSlots.push({id:String(row.id),csv,pdf});
    }else{
     append(JSON.stringify(row));
     if(table==='receipts')manifest.push({table:'receipts',id:String(row.id),sha256:String(row.sha256),bytes:Number(row.size)});
     if(table==='expense_exception_decisions')hasExceptionDecisions=true;
    }
   }
  }
  await read('CLOSE backup_rows');
  append(']');
 }
 append('},"manifest":[');
 for(const [index,receipt] of manifest.entries())append(`${index?',':''}${JSON.stringify(receipt)}`);
 append('],"bytes":[');
 const receiptSlots:number[]=[];
 for(const [index,receipt] of manifest.entries()){
  append(`${index?',':''}${JSON.stringify(receipt).slice(0,-1)},"base64":"`);
  receiptSlots.push(chunks.push('')-1);
  append('"}');
 }
 append('],"currentDecisionIds":[');
 let firstDecision=true;
 const decidedReports=hasExceptionDecisions?(await read<{id:string;owner_id:string}>(`
  SELECT DISTINCT report.id,report.owner_id FROM expense_exception_decisions decision
  JOIN expense_lines line ON line.company_id=decision.company_id AND line.id=decision.line_id AND line.removed_at IS NULL
  JOIN expense_reports report ON report.company_id=line.company_id AND report.id=line.report_id
  WHERE decision.company_id=$1 ORDER BY report.id`,tenant)).rows:[];
 for(const report of decidedReports){
  signal?.throwIfAborted();
  for(const id of await findCurrentDecisionIds(c,a,report,signal)){
   append(`${firstDecision?'':','}${JSON.stringify(id)}`);
   firstDecision=false;
  }
 }
 append(']');

 const hmac=createHmac('sha256',signingKey());
 for(const {id,csv,pdf} of exportSlots){
  const {rows:[batch]}=await read<{csv_bytes:Buffer;pdf_bytes:Buffer}>('SELECT csv_bytes,pdf_bytes FROM export_batches WHERE company_id=$1 AND id=$2',[a.company_id,id]);
  chunks[csv]=batch.csv_bytes.toString('base64');
  chunks[pdf]=batch.pdf_bytes.toString('base64');
 }
 // The manifest and originals come from the same snapshot. Pack small receipts
 // together without holding more than one maximum-sized receipt of raw bytes per read.
 for(let start=0;start<manifest.length;){
  let end=start+1,bytes=manifest[start].bytes;
  while(end<manifest.length&&end-start<maxReceiptBatchRows&&bytes+manifest[end].bytes<=maxReceiptBatchBytes){
   bytes+=manifest[end].bytes;
   end++;
  }
  const batch=manifest.slice(start,end);
  const {rows}=await read<{id:string;original:Buffer}>(
   'SELECT id,original FROM receipts WHERE company_id=$1 AND id=ANY($2::uuid[])',[a.company_id,batch.map(receipt=>receipt.id)]);
  const originals=new Map(rows.map(row=>[row.id,row.original]));
  for(const [index,receipt] of batch.entries()){
   const original=originals.get(receipt.id);
   if(!original||original.length!==receipt.bytes||digestBytes(original)!==receipt.sha256)
    throw new HttpError(409,'A stored receipt failed its checksum.');
   chunks[receiptSlots[start+index]]=original.toString('base64');
  }
  start=end;
 }
 for(const chunk of chunks)hmac.update(chunk);
 const signature=hmac.update('}').digest('hex');
 await read('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,a.user_id,'recovery.exported',signature]);
 chunks.push(`,"signature":"${signature}"}`);
 return chunks;
}

export function streamCompanyBackup(chunks:string[],signal:AbortSignal,releaseSlot:()=>void|Promise<void>,idleMs=backupIdleMs){
 chunks.reverse();
 let finished=false;
 let cancelled=false;
 let releasing:void|Promise<void>;
 let current='';
 let offset=0;
 let abort:()=>void;
 let idleTimer:ReturnType<typeof setTimeout>|undefined;
 let downloadTimer:ReturnType<typeof setTimeout>|undefined;
 function release(){
  if(finished)return releasing;
  finished=true;
  clearTimeout(idleTimer);
  clearTimeout(downloadTimer);
  chunks.length=0;
  current='';
  signal.removeEventListener('abort',abort);
  releasing=releaseSlot();
  return releasing;
 }
 async function finish(controller:ReadableStreamDefaultController<Uint8Array>){
  await release();
  if(!cancelled)controller.close();
 }
 function resetIdleDeadline(controller:ReadableStreamDefaultController<Uint8Array>){
  clearTimeout(idleTimer);
  idleTimer=setTimeout(()=>{
   controller.error(new Error('Company backup download timed out.'));
   release();
  },idleMs);
 }
 return new ReadableStream<Uint8Array>({
   start(controller){
    abort=()=>{controller.error(signal.reason);release();};
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
    else {
     resetIdleDeadline(controller);
     downloadTimer=setTimeout(()=>{
      controller.error(new Error('Company backup download timed out.'));
      release();
     },backupDownloadMs);
    }
   },
   async pull(controller){
    while(!current&&chunks.length){current=chunks.pop()??'';offset=0;}
    if(!current)return finish(controller);
    let end=Math.min(current.length,offset+backupChunkCharacters);
    if(end<current.length){
     const last=current.charCodeAt(end-1);
     const next=current.charCodeAt(end);
     if(last>=0xd800&&last<=0xdbff&&next>=0xdc00&&next<=0xdfff)end--;
    }
    controller.enqueue(Buffer.from(current.slice(offset,end)));
    offset=end;
    if(offset===current.length)current='';
    if(current||chunks.length)resetIdleDeadline(controller);
    else await finish(controller);
   },
   cancel(){
    cancelled=true;
    return release();
   }
 });
}

async function reserveBackup(id:string,a:Actor,signal:AbortSignal,onInsert:()=>void) {
 return transaction(async c=>{
  // All instances share this transaction lock. The lease survives the staging
  // commit and needs no database connection while the client reads the download.
  await c.query("SET LOCAL statement_timeout = '2s'");
  await c.query(backupAdmissionLock);
  await c.query('DELETE FROM backup_leases WHERE expires_at<=now()');
  onInsert();
  const lease=await c.query(`
   INSERT INTO backup_leases (id,company_id,user_id,expires_at)
   SELECT $1,$2,$3,clock_timestamp()+$4::int*interval '1 millisecond'
   WHERE (SELECT count(*) FROM backup_leases)<$5
   ON CONFLICT DO NOTHING
  `,[id,a.company_id,a.user_id,backupLeaseMs,maxConcurrentBackups]);
  return lease.rowCount===1;
 },signal);
}

async function releaseBackup(id:string,uncertainReservation=false) {
 const deadline=AbortSignal.timeout(7_000);
 try {
  for(;;){
   try {
    await transaction(async c=>{
     // A cancelled COMMIT can still have written the lease. Take the same lock
     // before deleting so cleanup cannot race the reservation that created it.
     if(uncertainReservation)await c.query(backupAdmissionLock);
     await c.query('DELETE FROM backup_leases WHERE id=$1',[id]);
    },deadline);
    return;
   } catch(error) {
    if(!(error instanceof BackupCheckoutUnavailable))throw error;
    // An aborted staging checkout still occupies an admission slot until
    // the pool settles it. Retry without holding a database connection.
    await delay(100,undefined,{signal:deadline});
   }
  }
 } catch {
  // An instance crash or database outage is recovered by the lease expiry.
 }
}

export async function backupCompany(request:Request){
 const a=await actor(request,['admin']);
 const leaseId=randomUUID();
 const release=()=>releaseBackup(leaseId);
 const deadline=AbortSignal.timeout(backupStagingMs);
 const stagingSignal=AbortSignal.any([request.signal,deadline]);
 let reserved=false;
 let reservationSettled=false;
 let reservationStarted=false;
 let cancelledDuringCollection=false;
 try{
  reserved=await reserveBackup(leaseId,a,stagingSignal,()=>{reservationStarted=true;});
  reservationSettled=true;
  if(!reserved)throw new HttpError(503,'Company backups are busy. Try again shortly.');
  const chunks=await transaction(c=>stageCompanyBackup(c,a,stagingSignal,()=>{cancelledDuringCollection=true;}),stagingSignal);
  const body=streamCompanyBackup(chunks,request.signal,release);
  return new Response(body,{headers:{'Content-Type':'application/json','Content-Disposition':`attachment; filename="claim-backup-${a.company_id}.json"`}});
 }catch(error){
  if(cancelledDuringCollection){
   // Let this transaction's statement expire without sending a process-ID cancellation.
   setTimeout(release,backupStatementMs).unref();
  }else if(reserved||(!reservationSettled&&reservationStarted))await releaseBackup(leaseId,!reservationSettled);
  if(request.signal.aborted)throw new HttpError(408,'The backup request was cancelled.');
  if(error instanceof BackupCheckoutUnavailable)throw new HttpError(503,'Company backups are busy. Try again shortly.');
  if(deadline.aborted||(error as {code?:string})?.code==='57014')throw new HttpError(503,'Backup preparation timed out. Try again shortly.');
  throw error;
 }
}

function maps(data:Data){const result:Record<string,Map<string,string>>={};for(const table of tables){result[table]=new Map();for(const id of ids(data[table]??[]))result[table].set(id,randomUUID());}return result;}
function mapped(m:Record<string,Map<string,string>>,table:string,value:unknown){return value===null||value===undefined?value:m[table]?.get(String(value))??value;}
function rewrite(table:Table,row:RecoveryRow,newCompany:string,m:Record<string,Map<string,string>>){
 const v:RecoveryRow={...row};if('company_id'in v)v.company_id=newCompany;if('id'in v)v.id=m[table].get(String(v.id));
 const refs:Record<Table,Record<string,string>>={
  company_policy:{company_id:'companies'},memberships:{},teams:{},team_members:{team_id:'teams',member_id:'memberships'},categories:{},cost_centers:{},invitations:{team_id:'teams',invited_by:'memberships'},expense_reports:{owner_id:'memberships'},expense_lines:{report_id:'expense_reports',category_id:'categories',cost_center_id:'cost_centers'},receipts:{line_id:'expense_lines'},receipt_jobs:{receipt_id:'receipts'},expense_exception_decisions:{line_id:'expense_lines',actor_id:'memberships'},expense_line_edits:{line_id:'expense_lines',receipt_id:'receipts'},report_revisions:{report_id:'expense_reports',supersedes_id:'report_revisions'},report_approvals:{report_id:'expense_reports',approver_id:'memberships'},report_audit_links:{report_id:'expense_reports'},report_comments:{report_id:'expense_reports',author_id:'memberships'},report_comment_history:{report_id:'expense_reports',comment_id:'report_comments',actor_id:'memberships'},export_batches:{},foundation_audit:{},delivery_jobs:{},delivery_attempts:{job_id:'delivery_jobs'},csv_import_batches:{created_by:'memberships'},report_due_reminders:{report_id:'expense_reports'}
 };
 for(const [key,target] of Object.entries(refs[table]))if(key in v)v[key]=mapped(m,target,v[key]);
 if(table==='report_due_reminders')v.report_revision??=0;
 if(table==='invitations'){v.token_hash=createHash('sha256').update(randomBytes(32)).digest('hex');v.revoked_at=new Date().toISOString();}
 if(table==='report_revisions'&&v.snapshot){
  const s=object(v.snapshot),setCompany=(value:RecoveryRow)=>{if('company_id'in value)value.company_id=newCompany;};
  if(s.report){const report=object(s.report);if('id'in report)report.id=mapped(m,'expense_reports',report.id);if('owner_id'in report)report.owner_id=mapped(m,'memberships',report.owner_id);s.report=report;}
  if(s.policy){const policy=object(s.policy);setCompany(policy);s.policy=policy;}
  if(Array.isArray(s.lines))s.lines=s.lines.map(value=>{const line=object(value);if('id'in line)line.id=mapped(m,'expense_lines',line.id);setCompany(line);if('report_id'in line)line.report_id=mapped(m,'expense_reports',line.report_id);if('category_id'in line)line.category_id=mapped(m,'categories',line.category_id);if('cost_center_id'in line)line.cost_center_id=mapped(m,'cost_centers',line.cost_center_id);return line;});
  if(Array.isArray(s.receipts))s.receipts=s.receipts.map(value=>{const receipt=object(value);if('id'in receipt)receipt.id=mapped(m,'receipts',receipt.id);setCompany(receipt);if('line_id'in receipt)receipt.line_id=mapped(m,'expense_lines',receipt.line_id);return receipt;});
  if(Array.isArray(s.exceptions))s.exceptions=s.exceptions.map(value=>{const exception=object(value);if('lineId'in exception)exception.lineId=mapped(m,'expense_lines',exception.lineId);return exception;});v.snapshot=s;
 }
 if(table==='export_batches'&&Array.isArray(v.report_revision_ids))v.report_revision_ids=(v.report_revision_ids as unknown[]).map(value=>{const revision=object(value);if('reportId'in revision)revision.reportId=mapped(m,'expense_reports',revision.reportId);if('revisionId'in revision)revision.revisionId=mapped(m,'report_revisions',revision.revisionId);return revision;});
 if(table==='report_audit_links'||table==='foundation_audit'){const mapId=(value:unknown)=>{for(const byTable of Object.values(m))if(byTable.has(String(value)))return byTable.get(String(value));return value;};if(table==='foundation_audit'&&typeof v.target==='string')v.target=mapId(v.target);if(table==='report_audit_links'&&typeof v.detail==='string')v.detail=v.detail.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi,id=>String(mapId(id)));}
 if(table==='delivery_jobs'){v.status='cancelled';v.event_key=`restored:${newCompany}:${v.id}`;v.managed_request=null;v.managed_phase=null;v.approval_receipt_started_at=null;}
 return v;
}
async function insertRow(c:PoolClient,table:Table,row:RecoveryRow,restorerId:string,columnCache:Map<Table,Set<string>>){
 const v:RecoveryRow={...row};if(table==='export_batches'&&Array.isArray(v.report_revision_ids))v.report_revision_ids=JSON.stringify(v.report_revision_ids);
 if(table==='receipts'){v.original=`\\x${Buffer.from(String(v.original_base64??''),'base64').toString('hex')}`;delete v.original_base64;}
 if(table==='export_batches'){for(const k of ['csv_bytes','pdf_bytes']){v[k]=`\\x${Buffer.from(String(v[`${k}_base64`]??''),'base64').toString('hex')}`;delete v[`${k}_base64`];}}
 if(table==='memberships'){const restorer=String(v.user_id)===restorerId;v.active=restorer;if(restorer)v.role='admin';}
 let columns=columnCache.get(table);if(!columns){columns=new Set((await c.query('SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1',[table])).rows.map(r=>String(r.column_name)));columnCache.set(table,columns);}
 if(Object.keys(v).some(key=>!columns!.has(key)))throw new HttpError(400,`Backup contains an unknown column for ${table}.`);
 const json=JSON.stringify(v);try{await c.query(`INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}",$1::jsonb)`,[json]);}catch(e){throw new Error(`Recovery insert failed for ${table}: ${(e as Error).message}`);}
}
export async function restoreCompany(request:Request){
 const a=await actor(request,['admin']);
 const expiresAt=performance.now()+restoreRequestMs;
 const deadline=AbortSignal.timeout(restoreRequestMs);
 const disconnected=new AbortController();
 const signal=AbortSignal.any([request.signal,deadline,disconnected.signal]);
 const timedOut=()=>new HttpError(503,'Company restore timed out. Try again shortly.');
 const checkDeadline=()=>{
  signal.throwIfAborted();
  // The timeout callback cannot run while parsing or verifying a large backup.
  if(performance.now()>=expiresAt)throw timedOut();
 };
 try {
  return await transaction(async c=>{
   const disconnect=(error:Error)=>disconnected.abort(error);
   c.on('error',disconnect);
   try {
    await c.query(`SET LOCAL statement_timeout='${restoreStatementMs}ms'`);
    await c.query(`SET LOCAL idle_in_transaction_session_timeout='${restoreRequestMs+restoreStatementMs}ms'`);
    // All replicas share these transaction locks. A rollback or a lost database
    // session releases the locks along with any uncommitted restore writes.
    const {rows:[company]}=await c.query<{admitted:boolean}>(
     "SELECT pg_try_advisory_xact_lock(hashtextextended('claim-restore-company:' || $1::text, 0)) AS admitted",
     [a.company_id]);
    if(!company.admitted)throw new HttpError(503,'Company restores are busy. Try again shortly.');
    const {rows:[deployment]}=await c.query<{admitted:boolean}>(`
     SELECT CASE WHEN pg_try_advisory_xact_lock(hashtext('claim-restore'), 1) THEN true
                 ELSE pg_try_advisory_xact_lock(hashtext('claim-restore'), 2) END AS admitted
    `);
    if(!deployment.admitted)throw new HttpError(503,'Company restores are busy. Try again shortly.');
    checkDeadline();
    const raw=await boundedText(request,80*1024*1024,signal);
    const response=await restoreCompanyBackup(a,raw,work=>work(c),checkDeadline);
    checkDeadline();
    return response;
   } finally {
    c.removeListener('error',disconnect);
   }
  },signal,undefined,restoreCommitAcknowledgementMs);
 } catch(error) {
  if(error instanceof CommitUnconfirmed)throw new HttpError(503,'Neander Expense Management could not confirm whether the restore completed. Check your companies before trying again.');
  if(request.signal.aborted)throw new HttpError(408,'The restore request was cancelled.');
  if(deadline.aborted||(error as {code?:string})?.code==='57014')throw timedOut();
  if(error instanceof BackupCheckoutUnavailable)throw new HttpError(503,'Company restores are busy. Try again shortly.');
  throw error;
 }
}

export async function restoreCompanyBackup(a:Actor,raw:string,runTransaction=transaction,checkDeadline?:()=>void){
 checkDeadline?.();
 let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw new HttpError(400,'Provide a valid Neander Expense Management backup JSON file.');}
 checkDeadline?.();
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new HttpError(400,'Provide a valid Neander Expense Management backup JSON file.');
 const backup=parsed as RecoveryRow,supplied=backup.signature;delete backup.signature;if(backup.format!=='claim-company-backup-v1'||typeof supplied!=='string'||! /^[0-9a-f]{64}$/.test(supplied))throw new HttpError(400,'Backup signature is invalid.');const expected=Buffer.from(sign(backup),'hex'),actual=Buffer.from(supplied,'hex');if(expected.length!==actual.length||!timingSafeEqual(expected,actual))throw new HttpError(400,'Backup signature is invalid.');
 if(backup.companyId!==a.company_id)throw new HttpError(403,'Restore a backup created for the currently selected company.');
 const data=backup.tables as Data;if(!data||tables.some(t=>!Array.isArray(data[t])))throw new HttpError(400,'Backup is missing company tables.');
 // Legacy v1 backups contain preview rows and may include the original CSV on applied rows.
 data.csv_import_batches=data.csv_import_batches.filter(row=>row.status!=='previewed').map(row=>({...row,csv:''}));
 if(!Array.isArray(backup.bytes)||backup.bytes.length!==data.receipts.length||!Array.isArray(backup.manifest)||backup.manifest.length!==data.receipts.length)throw new HttpError(400,'Backup receipt manifest is incomplete.');
 const byteRows=backup.bytes as ReceiptBytes[],summaryRows=backup.manifest as ReceiptSummary[];
 const receiptManifest=new Map<string,ReceiptBytes>(byteRows.map(r=>[String(r.id),r]));if(receiptManifest.size!==data.receipts.length)throw new HttpError(400,'Backup receipt manifest contains duplicate IDs.');
 const manifestById=new Map<string,ReceiptSummary>(summaryRows.map(r=>[String(r.id),r]));
 for(const r of data.receipts){
  checkDeadline?.();
  const manifest=receiptManifest.get(String(r.id)),summary=manifestById.get(String(r.id));
  if(!manifest||!summary||typeof manifest.base64!=='string')throw new HttpError(400,'Backup is missing receipt bytes.');
  const b=Buffer.from(manifest.base64,'base64');
  if(digestBytes(b)!==manifest.sha256||manifest.sha256!==summary.sha256||manifest.table!=='receipts'||manifest.bytes!==summary.bytes||summary.bytes!==Number(r.size)||manifest.sha256!==r.sha256||b.length!==manifest.bytes||b.length!==Number(r.size))throw new HttpError(400,'Receipt SHA256 verification failed.');
 }
 checkDeadline?.();
 const companyId=randomUUID(),m=maps(data),restoredCounts:Record<string,number>={},restoredRevisions:Array<{revisionId:string;sourceSha256:string;restoredSha256:string}>=[],sourceTotal=data.expense_lines.reduce((n,row)=>n+BigInt(String(row.company_minor??0)),0n).toString();
 await runTransaction(async c=>{
  checkDeadline?.();
  const active=(await c.query("SELECT id FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND role='admin' AND active FOR SHARE",[a.id,a.company_id,a.user_id])).rowCount;if(!active)throw new HttpError(403,'Administrator access is no longer active.');
  const source=(await c.query('SELECT name,currency FROM companies WHERE id=$1',[a.company_id])).rows[0];if(!source)throw new HttpError(404,'Current company no longer exists.');
  const sourceUsers=new Set((await c.query('SELECT user_id FROM memberships WHERE company_id=$1',[a.company_id])).rows.map(r=>String(r.user_id)));if(data.memberships.some(row=>!sourceUsers.has(String(row.user_id))))throw new HttpError(400,'Backup contains a membership that was not part of the source company.');
  const sourceCompany=object(backup.company),columnCache=new Map<Table,Set<string>>();
  // PostgreSQL writes bytes as hex. A backup from before logos has none.
  const logo=typeof sourceCompany.logo==='string'&&/^\\x[0-9a-f]+$/.test(sourceCompany.logo)?Buffer.from(sourceCompany.logo.slice(2),'hex'):null;
  if(logo&&logo.length>LOGO_BYTES)throw new HttpError(400,'The company logo in this backup is too large.');
  await c.query('INSERT INTO companies(id,name,currency,restored_from,logo,logo_version) VALUES($1,$2,$3,$4,$5,$6)',[companyId,`${String(sourceCompany.name??source.name).slice(0,110)} (restored)`,sourceCompany.currency??source.currency,a.company_id,logo,logo&&newLogoVersion()]);
  for(const table of tables){const rows=[...(data[table]??[])];if(table==='report_revisions')rows.sort((a,b)=>String(a.report_id).localeCompare(String(b.report_id))||Number(a.revision)-Number(b.revision));for(const original of rows){const input={...original};if(table==='receipts')input.original_base64=receiptManifest.get(String(original.id))?.base64;if(table==='report_revisions'){const snapshot=object(original.snapshot);if(createHash('sha256').update(stableJson(snapshot)).digest('hex')!==original.sha256)throw new HttpError(400,'A report revision checksum is invalid.');}if(table==='export_batches'){for(const k of ['csv','pdf']){const bytes=Buffer.from(String(original[`${k}_bytes_base64`]??''),'base64');if(digestBytes(bytes)!==original[`${k}_sha256`])throw new HttpError(400,`A finance ${k.toUpperCase()} checksum is invalid.`);}}const row=rewrite(table,input,companyId,m);if(table==='report_revisions'){row.snapshot=(await c.query('SELECT $1::jsonb AS snapshot',[JSON.stringify(row.snapshot)])).rows[0].snapshot;row.sha256=createHash('sha256').update(stableJson(row.snapshot)).digest('hex');}await insertRow(c,table,row,a.user_id,columnCache);if(table==='report_revisions'){const check=(await c.query('SELECT snapshot,sha256 FROM report_revisions WHERE company_id=$1 AND id=$2',[companyId,row.id])).rows[0];const restoredSha256=createHash('sha256').update(stableJson(check.snapshot)).digest('hex');if(restoredSha256!==check.sha256)throw new HttpError(409,'Restored report revision checksum does not match.');restoredRevisions.push({revisionId:String(row.id),sourceSha256:String(original.sha256),restoredSha256});}if(table==='export_batches'){const restored=(await c.query('SELECT csv_bytes,pdf_bytes,csv_sha256,pdf_sha256 FROM export_batches WHERE company_id=$1 AND id=$2',[companyId,row.id])).rows[0];if(digestBytes(Buffer.from(restored.csv_bytes))!==restored.csv_sha256||digestBytes(Buffer.from(restored.pdf_bytes))!==restored.pdf_sha256)throw new HttpError(409,'Restored finance export checksum does not match.');}}restoredCounts[table]=rows.length;}
  if(!data.memberships.some(row=>String(row.user_id)===a.user_id)){await insertRow(c,'memberships',{id:randomUUID(),company_id:companyId,user_id:a.user_id,role:'admin',active:true,version:1},a.user_id,columnCache);restoredCounts.memberships++;}
  await c.query("UPDATE receipt_jobs SET status='failed',last_error='Restored copy' WHERE company_id=$1 AND status IN ('queued','running')",[companyId]);
  for(const table of tables){const condition=table==='delivery_attempts'?"job_id IN (SELECT id FROM delivery_jobs WHERE company_id=$1)":'company_id=$1';const count=Number((await c.query(`SELECT count(*)::int AS n FROM "${table}" WHERE ${condition}`,[companyId])).rows[0].n);if(count!==restoredCounts[table])throw new HttpError(409,`Restored ${table} row count does not match the backup.`);}
  const check=(await c.query('SELECT COALESCE(sum(company_minor),0)::text AS total FROM expense_lines WHERE company_id=$1',[companyId])).rows[0];if(check.total!==sourceTotal)throw new HttpError(409,'Restored report totals do not match the backup.');
  for(const row of data.receipts){const restored=(await c.query('SELECT original,sha256,size FROM receipts WHERE company_id=$1 AND id=$2',[companyId,m.receipts.get(String(row.id))])).rows[0],bytes=Buffer.from(restored.original);if(digestBytes(bytes)!==restored.sha256||bytes.length!==Number(restored.size))throw new HttpError(409,'Restored receipt SHA256 verification failed.');}
  const currentIds=new Set((Array.isArray(backup.currentDecisionIds)?backup.currentDecisionIds as string[]:[]).map(id=>m.expense_exception_decisions.get(String(id))).filter((id):id is string=>Boolean(id)));
  if(currentIds.size){
   checkDeadline?.();
   const {rows:[restorerMembership]}=await c.query<{id:string}>("SELECT id FROM memberships WHERE company_id=$1 AND user_id=$2 AND active AND role='admin' ORDER BY id LIMIT 1",[companyId,a.user_id]);
   const restoredActor={...a,company_id:companyId,id:restorerMembership.id,role:'admin' as const};
   const {rows:decidedReports}=await c.query<{id:string;owner_id:string;decision_ids:string[]}>(`
    SELECT report.id,report.owner_id,array_agg(decision.id) AS decision_ids
    FROM expense_exception_decisions decision
    JOIN expense_lines line ON line.company_id=decision.company_id AND line.id=decision.line_id AND line.removed_at IS NULL
    JOIN expense_reports report ON report.company_id=line.company_id AND report.id=line.report_id
    WHERE decision.company_id=$1 AND decision.id=ANY($2::uuid[])
    GROUP BY report.id,report.owner_id`,[companyId,[...currentIds]]);
   for(const report of decidedReports){
    checkDeadline?.();
    await refreshExceptionEvidenceForDecisions(c,restoredActor,report,report.decision_ids);
   }
  }
  await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,a.user_id,'recovery.restored',companyId]);
  await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),companyId,a.user_id,'recovery.restored.from',String(backup.companyId)]);
 });
 return Response.json({restored:true,companyId,counts:restoredCounts,totalMinor:sourceTotal,receiptSha256Verified:data.receipts.length,revisions:restoredRevisions});
}
