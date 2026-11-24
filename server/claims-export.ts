import { randomUUID, createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { transaction } from './transaction';
import { HttpError, type Actor } from './http';
import { csvCell } from '../lib/csv';

const sha=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
function safeText(value:unknown){return String(value??'').normalize('NFKD').replace(/[^\x20-\x7E]/g,'?').slice(0,180);}
type JsonRow=Record<string,unknown>;
type ExportLine={report:JsonRow;revision:JsonRow;line:JsonRow;receipts:JsonRow[];approvals:JsonRow[]};

async function pdfPacket(items:ExportLine[],currency:string,grand:bigint,batchId:string,version:number){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);let page=pdf.addPage(),y=page.getHeight()-48;
 const newPage=()=>{page=pdf.addPage();y=page.getHeight()-48;};
 const write=(value:string,size=9,strong=false)=>{if(y<48)newPage();page.drawText(safeText(value),{x:42,y,size,font:strong?bold:font,color:rgb(.12,.16,.22),maxWidth:510});y-=size+6;};
 write(`Claim finance packet - Batch ${batchId} v${version}`,16,true);write('Expense reports approved for export; export does not indicate payment.',9);y-=8;
 let check=0n;
 for(const item of items){
  const {report,revision,line,receipts,approvals}=item,amount=BigInt(String(line.company_minor??'0'));check+=amount;
  write(`${report.title} | Report ${report.id} | Revision ${revision.revision}`,11,true);
  write(`${line.merchant||'Merchant missing'} | ${line.expense_date||''} | ${line.original_amount||''} ${line.original_currency||''} | Company total ${amount} ${currency}`);
  write(`Line ${line.id} | Rate ${line.rate??'1'} | Rate date ${line.rate_date??'same currency'} | Purpose ${line.purpose||''}`);
  write(`Receipt references: ${receipts.length?receipts.map(r=>`${r.filename} (${r.sha256})`).join('; '):'none'}`);
  write(`Approvals: ${approvals.length?approvals.map(a=>`${a.stage} ${a.decision} by ${a.name||a.approver_id} at ${a.decided_at||''}${a.reason?` (${a.reason})`:''}`).join('; '):'none'}`);y-=8;
 }
 if(check!==grand)throw new Error('PDF packet total does not reconcile with CSV total.');write(`TOTAL ${grand.toString()} ${currency}`,12,true);
 return Buffer.from(await pdf.save());
}

export async function createFinanceExport(actor:Actor){
 if(!['finance','admin'].includes(actor.role))throw new HttpError(403,'Finance access is required to create exports.');
 return transaction(async c=>{
  await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[actor.company_id]);
  const reports=(await c.query("SELECT r.id AS report_id,r.title,r.currency,r.revision,rv.id AS revision_id,rv.snapshot,rv.sha256 FROM expense_reports r JOIN report_revisions rv ON rv.company_id=r.company_id AND rv.report_id=r.id AND rv.revision=r.revision WHERE r.company_id=$1 AND r.state='approved' ORDER BY r.id",[actor.company_id])).rows;
  if(!reports.length)throw new HttpError(409,'There are no approved, unexported reports to export.');
  const currency=String(reports[0].currency);if(reports.some(r=>r.currency!==currency))throw new HttpError(409,'Company currency changed across approved reports; export a single company currency batch.');
  const items:ExportLine[]=[];let total=0n;
  for(const row of reports){
   const snapshot=row.snapshot as JsonRow,approvalRows=(await c.query("SELECT ap.stage,ap.decision,ap.reason,ap.decided_at,ap.approver_id,u.name FROM report_approvals ap JOIN memberships m ON m.company_id=ap.company_id AND m.id=ap.approver_id JOIN auth_user u ON u.id=m.user_id WHERE ap.company_id=$1 AND ap.report_id=$2 AND ap.revision=$3 ORDER BY ap.created_at,ap.stage",[actor.company_id,row.report_id,row.revision])).rows as JsonRow[];
   const lines=(snapshot.lines as JsonRow[]),receiptRows=snapshot.receipts as JsonRow[];
   for(const line of lines){const receipts=receiptRows.filter(r=>r.line_id===line.id);items.push({report:{id:row.report_id,title:row.title,currency},revision:{id:row.revision_id,revision:row.revision,sha256:row.sha256},line,receipts,approvals:approvalRows});total+=BigInt(String(line.company_minor??'0'));}
  }
  const batchId=randomUUID(),version=Number((await c.query('SELECT COALESCE(max(version),0)+1 AS version FROM export_batches WHERE company_id=$1',[actor.company_id])).rows[0].version);
  const columns=['report_id','revision_id','revision','line_id','merchant','expense_date','original_amount','original_currency','rate','rate_date','company_minor','company_currency','receipt_references','approval_history'];
  const rows=[columns,...items.map(i=>[i.report.id,i.revision.id,i.revision.revision,i.line.id,i.line.merchant,i.line.expense_date,i.line.original_amount,i.line.original_currency,i.line.rate??'1',i.line.rate_date??'',String(i.line.company_minor??'0'),currency,i.receipts.map(r=>`${r.filename}:${r.sha256}`).join('; '),i.approvals.map(a=>`${a.stage}:${a.decision}:${a.name||a.approver_id}`).join('; ')]),['TOTAL','','','','','','','','','',total.toString(),currency,'','']];
  const csv=Buffer.from('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'utf8'),pdf=await pdfPacket(items,currency,total,batchId,version),revisionIds=reports.map(r=>({reportId:r.report_id,revisionId:r.revision_id,revision:r.revision,sha256:r.sha256}));
  // Reconcile by parsing the exact stored snapshot values used by both files.
  if(items.reduce((sum,item)=>sum+BigInt(String(item.line.company_minor??'0')),0n)!==total)throw new Error('Export totals failed exact reconciliation.');
  await c.query('INSERT INTO export_batches(id,company_id,version,created_by,report_revision_ids,csv_sha256,pdf_sha256,csv_bytes,pdf_bytes) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)',[batchId,actor.company_id,version,actor.user_id,JSON.stringify(revisionIds),sha(csv),sha(pdf),csv,pdf]);
  await c.query("UPDATE expense_reports SET state='exported',version=version+1,updated_at=now() WHERE company_id=$1 AND id=ANY($2::uuid[])",[actor.company_id,reports.map(r=>r.report_id)]);
  await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),actor.company_id,actor.user_id,'finance.export.created',batchId]);
  return Response.json({id:batchId,version,csvSha256:sha(csv),pdfSha256:sha(pdf),reportCount:reports.length,lineCount:items.length,totalMinor:total.toString(),currency});
 });
}

export async function readFinanceExport(actor:Actor,id:string|null,format:string|null){
 if(!['finance','admin'].includes(actor.role))throw new HttpError(403,'Finance access is required to download exports.');
 return transaction(async c=>{
  if(!id){const rows=(await c.query('SELECT id,version,created_at,report_revision_ids,csv_sha256,pdf_sha256 FROM export_batches WHERE company_id=$1 ORDER BY version DESC',[actor.company_id])).rows;return Response.json({batches:rows});}
  if(format!=='csv'&&format!=='pdf')throw new HttpError(400,'Choose CSV or PDF format.');
  const row=(await c.query('SELECT * FROM export_batches WHERE company_id=$1 AND id=$2',[actor.company_id,id])).rows[0];if(!row)throw new HttpError(404,'Export batch not found.');
  const csv=format==='csv',bytes=(csv?row.csv_bytes:row.pdf_bytes) as Buffer,expected=csv?row.csv_sha256:row.pdf_sha256;if(sha(bytes)!==expected)throw new HttpError(409,'Stored export checksum does not match.');
  return new Response(new Uint8Array(bytes),{headers:{'Content-Type':csv?'text/csv; charset=utf-8':'application/pdf','Content-Length':String(bytes.length),'Content-Disposition':`attachment; filename="claim-batch-${row.version}.${format}"`,'X-Claim-Batch':`Batch ${row.id} v${row.version} - re-download`,'X-Claim-SHA256':expected,'Cache-Control':'private, no-store'}});
 });
}
