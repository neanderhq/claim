import { randomUUID, createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { transaction } from './transaction';
import { HttpError, type Actor } from './http';
import { csvCell } from '../lib/csv';
import { decimalAmount, stableJson } from '../lib/expense-money';
import { pdfText } from '../lib/pdf-text';
import { storedDay } from '../lib/stored-day';

const sha=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
type JsonRow=Record<string,unknown>;
type ExportLine={report:JsonRow;revision:JsonRow;line:JsonRow;receipts:JsonRow[];approvals:JsonRow[];owner:JsonRow;previousBatch:JsonRow|null};

async function pdfPacket(items:ExportLine[],currency:string,grand:bigint,batchId:string,version:number,company:{name:string;logo:Buffer|null}){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);let page=pdf.addPage(),y=page.getHeight()-48;
 const newPage=()=>{page=pdf.addPage();y=page.getHeight()-48;};
 const write=(value:string,size=9,strong=false)=>{
  const face=strong?bold:font,maxWidth=510,x=42,lineHeight=size+5;
  const draw=(part:string)=>{if(y<48)newPage();page.drawText(part,{x,y,size,font:face,color:rgb(.12,.16,.22)});y-=lineHeight;};
  const words=pdfText(value).split(/\s+/);let line='';
  for(const word of words){
   let token=word;
   while(token&&face.widthOfTextAtSize(token,size)>maxWidth){
    let cut=1;while(cut<token.length&&face.widthOfTextAtSize(token.slice(0,cut+1),size)<=maxWidth)cut++;
    if(line){draw(line);line='';}draw(token.slice(0,cut));token=token.slice(cut);
   }
   const candidate=line?`${line} ${token}`:token;
   if(candidate&&face.widthOfTextAtSize(candidate,size)>maxWidth){draw(line);line=token;}else line=candidate;
  }
  if(line)draw(line);
 };
 if(company.logo){page.drawImage(await pdf.embedPng(company.logo),{x:42,y:y-28,width:40,height:40});const name=pdfText(company.name);let end=name.length;while(bold.widthOfTextAtSize(name.slice(0,end),12)>450)end--;page.drawText(name.slice(0,end),{x:94,y:y-12,size:12,font:bold,color:rgb(.12,.16,.22)});y-=60;}
 write(`Neander Expense Management finance packet - Batch ${batchId} v${version}`,16,true);write('Expense reports approved for export; export does not indicate payment.',9);y-=8;
 let check=0n;
 for(const item of items){
  const {report,revision,line,receipts,approvals,owner,previousBatch}=item,amount=BigInt(String(line.company_minor??'0'));check+=amount;
  write(`${report.title} | Report ${report.id} | Revision ${revision.revision}`,11,true);
  write(`Employee ${owner.name} (${owner.email})`);
  if(revision.supersedes_id&&previousBatch)write(`CORRECTION of exported revision ${previousBatch.revision}; supersedes revision ${revision.supersedes_revision}; previously exported in batch ${previousBatch.id} v${previousBatch.version}; not an additional claim`,10,true);
  else if(revision.supersedes_id)write(`Resubmitted after changes; revision ${revision.supersedes_revision} was never exported`,10,true);
  write(`${line.merchant||'Merchant missing'} | ${line.expense_date||''} | ${line.original_amount||''} ${line.original_currency||''} | Company total ${decimalAmount(amount,currency)} ${currency}`);
  write(`Line ${line.id} | Rate ${line.rate??'1'} | Rate date ${line.rate_date??'same currency'} | Purpose ${line.purpose||''}`);
  for(const receipt of receipts)write(`Receipt ${receipt.filename} ${receipt.sha256}`);
  if(!receipts.length)write('Receipt references: none');
  for(const approval of approvals){const decided=approval.decided_at?new Date(String(approval.decided_at)).toISOString():'pending';write(`Approval ${approval.stage}:${approval.decision}:${approval.name||approval.approver_id}:${decided}${approval.reason?` (${approval.reason})`:''}`);}
  if(!approvals.length)write('Approvals: none');y-=8;
 }
 if(check!==grand)throw new Error('PDF packet total does not reconcile with CSV total.');write(`TOTAL ${decimalAmount(grand,currency)} ${currency}`,12,true);
 return Buffer.from(await pdf.save());
}

export async function createFinanceExport(actor:Actor){
 if(!['finance','admin'].includes(actor.role))throw new HttpError(403,'Finance access is required to create exports.');
 return transaction(async c=>{
  if((await c.query('SELECT restored_from FROM companies WHERE id=$1',[actor.company_id])).rows[0]?.restored_from)throw new HttpError(409,'Restored copies are read-only');
  await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[actor.company_id]);
  // Keep membership changes serialized with the export even when writers skip the company lock.
  const membership=await c.query("SELECT id FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND active AND role IN ('finance','admin') FOR SHARE",[actor.id,actor.company_id,actor.user_id]);
  if(!membership.rowCount)throw new HttpError(403,'Finance access is required to create exports.');
  const reports=(await c.query("SELECT r.id AS report_id,r.title,r.currency,r.revision,rv.id AS revision_id,rv.snapshot,rv.sha256,rv.supersedes_id,(SELECT prior.revision FROM report_revisions prior WHERE prior.company_id=rv.company_id AND prior.id=rv.supersedes_id) AS supersedes_revision FROM expense_reports r JOIN report_revisions rv ON rv.company_id=r.company_id AND rv.report_id=r.id AND rv.revision=r.revision WHERE r.company_id=$1 AND r.state='approved' ORDER BY r.currency,r.id",[actor.company_id])).rows;
  if(!reports.length)throw new HttpError(409,'There are no approved, unexported reports to export.');
  const currency=String(reports[0].currency),selected=reports.filter(r=>r.currency===currency);
  const items:ExportLine[]=[];let total=0n;
  for(const row of selected){
   const snapshot=row.snapshot as JsonRow;
   if(createHash('sha256').update(stableJson(snapshot)).digest('hex')!==String(row.sha256))throw new HttpError(409,'Frozen report checksum does not match.');
   const approvalRows=(await c.query("SELECT ap.stage,ap.decision,ap.reason,ap.decided_at,ap.approver_id,ap.approver_id=r.owner_id AS by_owner,u.name FROM report_approvals ap JOIN expense_reports r ON r.company_id=ap.company_id AND r.id=ap.report_id JOIN memberships m ON m.company_id=ap.company_id AND m.id=ap.approver_id JOIN auth_user u ON u.id=m.user_id WHERE ap.company_id=$1 AND ap.report_id=$2 AND ap.revision=$3 AND ap.decision NOT IN ('reassigned','revoked') ORDER BY ap.created_at,ap.stage",[actor.company_id,row.report_id,row.revision])).rows as JsonRow[];
   const previousBatch=row.supersedes_id?(await c.query("SELECT batch.id,batch.version,exported->>'revision' AS revision,exported->>'revisionId' AS \"revisionId\" FROM export_batches batch CROSS JOIN LATERAL jsonb_array_elements(batch.report_revision_ids) exported WHERE batch.company_id=$1 AND exported->>'reportId'=$2 ORDER BY batch.version DESC LIMIT 1",[actor.company_id,String(row.report_id)])).rows[0]??null:null;
   const lines=(snapshot.lines as JsonRow[]).map((line):JsonRow=>({...line,expense_date:storedDay(line.expense_date),rate_date:line.rate_date?storedDay(line.rate_date):null})),receiptRows=snapshot.receipts as JsonRow[];
   for(const line of lines){const receipts=receiptRows.filter(r=>r.line_id===line.id);items.push({report:{id:row.report_id,title:row.title,currency},revision:{id:row.revision_id,revision:row.revision,sha256:row.sha256,supersedes_id:row.supersedes_id,supersedes_revision:row.supersedes_revision},line,receipts,approvals:approvalRows,owner:snapshot.owner as JsonRow,previousBatch});total+=BigInt(String(line.company_minor??'0'));}
  }
  const company=(await c.query<{name:string;logo:Buffer|null}>('SELECT name,logo FROM companies WHERE id=$1',[actor.company_id])).rows[0];
  const batchId=randomUUID(),version=Number((await c.query('SELECT COALESCE(max(version),0)+1 AS version FROM export_batches WHERE company_id=$1',[actor.company_id])).rows[0].version);
  const columns=['report_id','revision_id','revision','line_id','merchant','expense_date','original_amount','original_currency','rate','rate_date','company_minor','company_amount','company_currency','supersedes_revision_id','previous_export_batch','previous_export_revision_id','employee_name','employee_email','category','cost_center','billable','purpose','receipt_references','approval_history','report_title'];
  const rows=[columns,...items.map(i=>[i.report.id,i.revision.id,i.revision.revision,i.line.id,i.line.merchant,i.line.expense_date,i.line.original_amount,i.line.original_currency,i.line.rate??'1',i.line.rate_date??'',String(i.line.company_minor??'0'),decimalAmount(String(i.line.company_minor??'0'),currency),currency,i.revision.supersedes_id??'',i.previousBatch?`${i.previousBatch.id} v${i.previousBatch.version}`:'',i.previousBatch?.revisionId??'',i.owner.name,i.owner.email,i.line.category_name??'',i.line.cost_center_name??'',i.line.billable?'true':'false',i.line.purpose,i.receipts.map(r=>`${r.filename}:${r.sha256}`).join('; '),i.approvals.map(a=>`${a.stage}:${a.decision}:${a.name||a.approver_id}:${a.decided_at?new Date(String(a.decided_at)).toISOString():'pending'}${a.by_owner?':approved by the owner':''}`).join('; '),i.report.title]),['TOTAL','','','','','','','','','',total.toString(),decimalAmount(total,currency),currency,'','','','','','','','','','','','']];
  const csv=Buffer.from('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'utf8'),pdf=await pdfPacket(items,currency,total,batchId,version,company),revisionIds=selected.map(r=>({reportId:r.report_id,revisionId:r.revision_id,revision:r.revision,sha256:r.sha256}));
  if(items.reduce((sum,item)=>sum+BigInt(String(item.line.company_minor??'0')),0n)!==total)throw new Error('Export totals failed exact reconciliation.');
  await c.query('INSERT INTO export_batches(id,company_id,version,created_by,report_revision_ids,csv_sha256,pdf_sha256,csv_bytes,pdf_bytes) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)',[batchId,actor.company_id,version,actor.user_id,JSON.stringify(revisionIds),sha(csv),sha(pdf),csv,pdf]);
  await c.query("UPDATE expense_reports SET state='exported',version=version+1,updated_at=now() WHERE company_id=$1 AND id=ANY($2::uuid[])",[actor.company_id,selected.map(r=>r.report_id)]);
  await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),actor.company_id,actor.user_id,'finance.export.created',batchId]);
  return Response.json({id:batchId,version,csvSha256:sha(csv),pdfSha256:sha(pdf),reportCount:selected.length,lineCount:items.length,totalMinor:total.toString(),currency});
 });
}

export async function readFinanceExport(actor:Actor,id:string|null,format:string|null){
 if(!['finance','admin'].includes(actor.role))throw new HttpError(403,'Finance access is required to download exports.');
 return transaction(async c=>{
  if(!id){
   const rows=(await c.query(`SELECT b.id,b.version,b.created_at,b.report_revision_ids,b.csv_sha256,b.pdf_sha256,u.name AS created_by_name,(SELECT m.id FROM memberships m WHERE m.company_id=b.company_id AND m.user_id=b.created_by) AS created_by_id,held.reports,held.currency,held.total_minor
    FROM export_batches b JOIN auth_user u ON u.id=b.created_by CROSS JOIN LATERAL (
     SELECT jsonb_agg(jsonb_build_object('id',r.id,'title',rv.snapshot->'report'->>'title','owner',rv.snapshot->'owner'->>'name','ownerId',r.owner_id) ORDER BY r.id) AS reports,min(r.currency) AS currency,
      sum((SELECT COALESCE(sum((line->>'company_minor')::numeric),0) FROM jsonb_array_elements(rv.snapshot->'lines') line))::text AS total_minor
     FROM jsonb_array_elements(b.report_revision_ids) item JOIN report_revisions rv ON rv.company_id=b.company_id AND rv.id::text=item->>'revisionId'
     JOIN expense_reports r ON r.company_id=rv.company_id AND r.id=rv.report_id
    ) held WHERE b.company_id=$1 ORDER BY b.version DESC`,[actor.company_id])).rows;
   const ready=(await c.query(`SELECT r.currency,count(DISTINCT r.id)::int AS count,COALESCE(sum(l.company_minor),0)::text AS total_minor FROM expense_reports r
    LEFT JOIN expense_lines l ON l.company_id=r.company_id AND l.report_id=r.id AND l.removed_at IS NULL WHERE r.company_id=$1 AND r.state='approved' GROUP BY r.currency ORDER BY r.currency`,[actor.company_id])).rows;
   return Response.json({batches:rows,ready});
  }
  if(format!=='csv'&&format!=='pdf')throw new HttpError(400,'Choose CSV or PDF format.');
  const row=(await c.query('SELECT * FROM export_batches WHERE company_id=$1 AND id=$2',[actor.company_id,id])).rows[0];if(!row)throw new HttpError(404,'Export batch not found.');
  const csv=format==='csv',bytes=(csv?row.csv_bytes:row.pdf_bytes) as Buffer,expected=csv?row.csv_sha256:row.pdf_sha256;if(sha(bytes)!==expected)throw new HttpError(409,'Stored export checksum does not match.');
  return new Response(new Uint8Array(bytes),{headers:{'Content-Type':csv?'text/csv; charset=utf-8':'application/pdf','Content-Length':String(bytes.length),'Content-Disposition':`attachment; filename="claim-batch-${row.version}.${format}"`,'X-Claim-Batch':`Batch ${row.id} v${row.version} - re-download`,'X-Claim-SHA256':expected,'Cache-Control':'private, no-store'}});
 });
}
