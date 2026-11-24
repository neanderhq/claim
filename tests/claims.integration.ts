import assert from 'node:assert/strict';
import { before, after, beforeEach, test } from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { query, getPool } from '../db/client';
import { POST as authPOST } from '../app/api/auth/[...all]/route';
import { GET, POST } from '../app/api/claims/route';
import { POST as upload } from '../app/api/claims/[reportId]/receipts/route';
import { GET as download } from '../app/api/receipts/[id]/route';
import { POST as retry } from '../app/api/receipts/[id]/ocr/route';
import { GET as exportGET, POST as exportPOST } from '../app/api/export/route';
import { POST as importPOST } from '../app/api/import/route';
import { GET as backupGET, POST as restorePOST } from '../app/api/recovery/route';
import { runTick } from '../server/automation';
import { runOcrJobs } from '../server/ocr';
import { extractReceipt, type Candidate } from '../server/ocr-extract';
import { amountMinor, convertExpense, decimalAmount, exponent, rateScaled, roundHalfEven, normalizeMerchant, calendarDate, MAX_MINOR } from '../lib/expense-money';
const origin='http://127.0.0.1:3000';
const stableJson=(value:unknown):string=>value instanceof Date?JSON.stringify(value.toISOString()):Array.isArray(value)?`[${value.map(stableJson).join(',')}]`:value&&typeof value==='object'?`{${Object.entries(value as Record<string,unknown>).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`:JSON.stringify(value)??'null';
type Person={id:string;userId:string;cookie:string;company:string};
const people:Record<string,Person>={};
let company:string,second:string,category:string,center:string,team:string,reportId:string,lineId:string;
function request(path:string,who='owner',body?:unknown,extra:Record<string,string>={}){
 const p=people[who];return new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',cookie:p?.cookie||'','x-claim-company':p?.company||company,...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
async function result(response:Response,status=200){const body=await response.json();assert.equal(response.status,status,JSON.stringify(body));return body;}
async function view(id=reportId,who='owner'){return result(await GET(request('/api/claims?id='+id,who)));}
async function mutate(body:Record<string,unknown>,who='owner',status=200){return result(await POST(request('/api/claims',who,body)),status);}
async function create(who='owner'){return (await mutate({action:'create',title:'Client visit · synthetic'},who,201)).id as string;}
async function add(id=reportId,overrides:Record<string,unknown>={}){
 const v=await view(id);await mutate({action:'line',reportId:id,version:v.report.version,merchant:'North Star, Coffee!',expenseDate:'2026-11-23',categoryId:category,purpose:'Client meeting',billable:true,costCenterId:center,notes:'No real expense',amount:'18.40',currency:'EUR',...overrides});return view(id);
}
async function uploadBytes(id:string,line:string,bytes:Buffer,mime:string,filename:string,who='owner',extra:Record<string,string>={}){
 const version=(await view(id,who==='peer'?'owner':who)).report.version;
 const req=new Request(`${origin}/api/claims/${id}/receipts?lineId=${line}`,{method:'POST',headers:{Origin:origin,cookie:people[who].cookie,'x-claim-company':people[who].company,'x-claim-version':String(version),'x-claim-filename':encodeURIComponent(filename),'content-type':mime,...extra},body:new Uint8Array(bytes)});
 return upload(req,{params:Promise.resolve({reportId:id})});
}
before(async()=>{
 company=randomUUID();second=randomUUID();category=randomUUID();center=randomUUID();team=randomUUID();
 for(const [id,name] of [[company,'Claims B company'],[second,'Claims B isolated']]){await query('INSERT INTO companies(id,name,currency) VALUES($1,$2,$3)',[id,name,'EUR']);await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,1000)',[id]);}
 for(const [key,role,tenant] of [['owner','employee',company],['peer','employee',company],['manager','manager',company],['unassigned','manager',company],['finance','finance',company],['admin','admin',company],['foreign','finance',second]]){
  // Each fixture identity is an independent onboarding event, not a burst test.
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const response=await authPOST(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email:`batch-b-${key}@example.test`,name:`B ${key}`,password:'Synthetic-claims-password-123'})}));
  const cookie=response.headers.getSetCookie().map(s=>s.split(';')[0]).join('; '),body=await result(response);
  const id=randomUUID();people[key]={id,userId:body.user.id,cookie,company:tenant};await query('UPDATE auth_user SET email_verified=true WHERE id=$1',[body.user.id]);await query('INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,$4)',[id,tenant,body.user.id,role]);
 }
 await query('INSERT INTO categories(id,company_id,name,threshold_minor) VALUES($1,$2,$3,$4)',[category,company,'Meals','5000']);
 await query('INSERT INTO cost_centers(id,company_id,name) VALUES($1,$2,$3)',[center,company,'Client services']);
 await query('INSERT INTO teams(id,company_id,name) VALUES($1,$2,$3)',[team,company,'Client team']);
 for(const key of ['owner','manager'])await query('INSERT INTO team_members(company_id,team_id,member_id,manager) VALUES($1,$2,$3,$4)',[company,team,people[key].id,key==='manager']);
});
beforeEach(async()=>{for(const p of Object.values(people))for(const key of [`member:${p.id}`,`claim-read:${p.id}`])await query('DELETE FROM request_limits WHERE key=$1',[createHash('sha256').update(key).digest('hex')]);});
after(async()=>{await getPool().end();});

test('recipe exact money: half-even ties, ISO exponents, 12-digit rates and 18-digit fractions',()=>{
 assert.equal(exponent('JPY'),0);assert.equal(exponent('EUR'),2);assert.equal(exponent('BHD'),3);
 assert.equal(amountMinor('0.01','EUR'),1n);assert.equal(amountMinor('1.5','EUR'),150n);assert.throws(()=>amountMinor('1.005','EUR'),/EUR allows at most 2 decimal places/);assert.throws(()=>amountMinor('0.5','JPY'),/JPY allows at most 0 decimal places/);
 assert.equal(amountMinor('90071992547409.93','EUR'),9007199254740993n);
 assert.equal(convertExpense(100n,'0.0065','JPY','EUR'),65n);
 assert.equal(convertExpense(105n,'1','EUR','JPY'),1n);assert.equal(convertExpense(150n,'1','EUR','JPY'),2n);assert.equal(convertExpense(250n,'1','EUR','JPY'),2n);
 assert.equal(convertExpense(1234n,'2','BHD','EUR'),247n);
 assert.equal(convertExpense(100n,'0.005','EUR','USD'),0n);assert.equal(convertExpense(300n,'0.005','EUR','USD'),2n);
 assert.equal(rateScaled('1.123456789012'),1123456789012n);assert.equal(convertExpense(9007199254740993n,'1.000000000001','EUR','USD'),9007199254750000n);
 assert.equal(roundHalfEven(5n,2n),2n);assert.equal(roundHalfEven(7n,2n),4n);
 assert.throws(()=>amountMinor('1.1234567890123456789','EUR'));assert.throws(()=>rateScaled('1.1234567890123'));assert.throws(()=>rateScaled('0'));assert.throws(()=>convertExpense(MAX_MINOR,'2','EUR','USD'));assert.throws(()=>amountMinor('1e5','EUR'));assert.throws(()=>exponent('BAD'));
 assert.equal(normalizeMerchant(' North Star, Coffee! '),'north star coffee');assert.throws(()=>calendarDate('2026-02-29'));
});

test('OCR monetary candidates preserve thousands and decimal punctuation without product-word currencies',()=>{
 const line=(text:string)=>({text,words:text.split(/\s+/).map(word=>({text:word,confidence:95}))});
 const dollars=extractReceipt([line('SHOP'),line('LARGE CUP 3.50'),line('TOTAL $1,234.56'),line('THANK YOU ALL')],'en-CA','CAD');assert.equal(dollars.amount.value,'1234.56');assert.equal(dollars.currency.value,'CAD');assert.equal(dollars.currency.state,'uncertain');
 assert.equal(extractReceipt([line('TOTALE EUR 1.234,56')]).amount.value,'1234.56');assert.equal(extractReceipt([line('TOTAL JPY 1,500')]).amount.value,'1500');
});

test('empty expense removal is soft and removed evidence stays stored but out of the frozen report',async()=>{
 const id=await create(),empty=await add(id,{merchant:'',expenseDate:'',categoryId:'',purpose:'',amount:'',currency:'EUR'}),removedLine=empty.lines[0].id,image=await readFile(new URL('fixtures/coffee.png',import.meta.url));
 const receipt=await result(await uploadBytes(id,removedLine,image,'image/png','removed-line.png'),201);await mutate({action:'remove_line',reportId:id,version:(await view(id)).report.version,lineId:removedLine});assert.equal((await view(id)).lines.length,0);assert.equal((await view(id)).receipts.length,0);assert.equal((await query('SELECT count(*)::int AS n FROM receipts WHERE id=$1',[receipt.id])).rows[0].n,1);await result(await uploadBytes(id,removedLine,image,'image/png','removed-after-removal.png'),404);await mutate({action:'submit',reportId:id,version:(await view(id)).report.version},'owner',409);
 const valid=await add(id,{amount:'2.00'});await mutate({action:'submit',reportId:id,version:valid.report.version});const revision=(await query<{snapshot:{lines:Array<{id:string}>}}>('SELECT snapshot FROM report_revisions WHERE report_id=$1',[id])).rows[0].snapshot;assert.equal(revision.lines.length,1);assert.equal(revision.lines[0].id,valid.lines[0].id);assert.equal((await query('SELECT count(*)::int AS n FROM receipts WHERE id=$1',[receipt.id])).rows[0].n,1);
});

test('OCR Use fills only empty fields and records per-field provenance',async()=>{
 const id=await create(),created=await add(id,{merchant:'User-set merchant',expenseDate:'',amount:'',currency:'EUR',rate:'',rateDate:''}),line=created.lines[0],image=await readFile(new URL('fixtures/coffee.png',import.meta.url)),receipt=await result(await uploadBytes(id,line.id,image,'image/png','ocr-use.png'),201);
 const extraction={merchant:{value:'OCR merchant',confidence:96,state:'ok'},date:{value:'2026-11-21',confidence:91,state:'ok'},amount:{value:'5.00',confidence:94,state:'ok'},currency:{value:'EUR',confidence:90,state:'ok'}};await query('UPDATE receipt_jobs SET status=\'ok\',result=$1 WHERE receipt_id=$2',[JSON.stringify(extraction),receipt.id]);
 await mutate({action:'apply_ocr',reportId:id,version:(await view(id)).report.version,lineId:line.id,receiptId:receipt.id,fields:['merchant','date','amount','currency']});let after=await view(id);assert.equal(after.lines[0].merchant,'User-set merchant');assert.equal(after.lines[0].expense_date.toISOString?.().slice(0,10)??String(after.lines[0].expense_date).slice(0,10),'2026-11-21');assert.equal(after.lines[0].original_amount,'5.00');assert.equal(after.lines[0].original_currency,'EUR');
 await mutate({action:'line',reportId:id,version:after.report.version,lineId:line.id,merchant:'User-set merchant',expenseDate:'2026-11-21',categoryId:category,purpose:'Client meeting',amount:'6.00',currency:'EUR'});after=await view(id);await mutate({action:'apply_ocr',reportId:id,version:after.report.version,lineId:line.id,receiptId:receipt.id,fields:['amount']});assert.equal((await view(id)).lines[0].original_amount,'6.00');assert.equal((await query("SELECT count(*)::int AS n FROM expense_line_edits WHERE line_id=$1 AND source='ocr' AND field='amount'",[line.id])).rows[0].n,1);
});

test('draft reports persist every line field and freeze decimal FX, date, exponents and conversion',async()=>{
 reportId=await create();let v=await add(reportId,{currency:'BHD',amount:'1.234',rate:'2.000000000001',rateDate:'2026-11-23'});lineId=v.lines[0].id;
 const line=v.lines[0];assert.equal(line.original_minor,'1234');assert.equal(line.company_minor,'247');assert.equal(line.rate_scaled,'2000000000001');assert.equal(line.rate_precision,12);assert.equal(line.rounding,'half-even');assert.equal(line.original_amount,'1.234');assert.equal(line.original_exponent,3);assert.equal(line.company_exponent,2);assert.equal(line.rate_date.slice(0,10),'2026-11-23');assert.equal(line.entered_by,people.owner.userId);assert.equal(line.category_id,category);assert.equal(line.cost_center_id,center);assert.equal(line.billable,true);assert.equal(line.notes,'No real expense');assert.equal(line.purpose,'Client meeting');
 const precisionId=await create(),precisionView=await view(precisionId);await mutate({action:'line',reportId:precisionId,version:precisionView.report.version,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'precision',amount:'10.005',currency:'EUR'},'owner',400);await mutate({action:'line',reportId:precisionId,version:precisionView.report.version,merchant:'North Star',expenseDate:'2026-11-23',categoryId:category,purpose:'precision',amount:'10.5',currency:'EUR'});assert.equal((await view(precisionId)).lines[0].original_amount,'10.50');
 await query("UPDATE companies SET currency='JPY' WHERE id=$1",[company]);v=await view();assert.equal(v.report.currency,'EUR');assert.equal(v.lines[0].company_minor,'247');assert.equal(v.lines[0].rate,'2.000000000001');await query("UPDATE companies SET currency='EUR' WHERE id=$1",[company]);
 await mutate({action:'title',reportId,version:1,title:'stale'},'owner',409);
 await add(reportId,{lineId,amount:'18.40',currency:'EUR',rate:'',rateDate:''});
 assert.equal((await query('SELECT count(*)::int n FROM expense_line_edits WHERE line_id=$1',[lineId])).rows[0].n,2);
 const before=(await view()).report.version;
 const simultaneous=await Promise.all(['A','B'].map(title=>POST(request('/api/claims','owner',{action:'title',reportId,version:before,title}))));assert.deepEqual(simultaneous.map(r=>r.status).sort(),[200,409]);
});

test('routes and downloads enforce own/team/company access, same origin, active membership and rate limits',async()=>{
 for(const who of ['owner','manager','finance','admin'])assert.equal((await view(reportId,who)).report.id,reportId);
 for(const who of ['peer','unassigned'])assert.equal((await GET(request('/api/claims?id='+reportId,who))).status,404);
 assert.equal((await GET(request('/api/claims?id='+reportId,'foreign',undefined,{'x-claim-company':company}))).status,403);
 await mutate({action:'title',reportId,version:(await view()).report.version,title:'not mine'},'manager',403);
 assert.equal((await POST(request('/api/claims','owner',{action:'create',title:'cross-site'},{Origin:'https://evil.test'}))).status,403);
 assert.equal((await GET(request('/api/claims','owner',undefined,{Origin:'https://evil.test'}))).status,403);
 assert.equal((await GET(request('/api/claims','owner',undefined,{cookie:''}))).status,401);
 await query('UPDATE teams SET active=false WHERE id=$1',[team]);assert.equal((await GET(request('/api/claims?id='+reportId,'manager'))).status,404);await query('UPDATE teams SET active=true WHERE id=$1',[team]);
 await query('UPDATE memberships SET active=false WHERE id=$1',[people.owner.id]);assert.equal((await GET(request('/api/claims'))).status,403);await query('UPDATE memberships SET active=true WHERE id=$1',[people.owner.id]);
 const hash=createHash('sha256').update('claim-read:'+people.owner.id).digest('hex');await query("INSERT INTO request_limits(key,count,expires_at) VALUES($1,120,now()+interval '1 minute') ON CONFLICT(key) DO UPDATE SET count=120,expires_at=now()+interval '1 minute'",[hash]);assert.equal((await GET(request('/api/claims'))).status,429);
});

test('uploads validate bytes/type/size and preserve exact PostgreSQL originals and hashes',async()=>{
 const bytes=await readFile(new URL('fixtures/coffee.png',import.meta.url));
 await result(await uploadBytes(reportId,lineId,bytes,'image/jpeg','fake.jpg'),415);
 await result(await uploadBytes(reportId,lineId,Buffer.from('not a receipt'),'image/png','bad.png'),415);
 await result(await uploadBytes(reportId,lineId,bytes,'image/webp','bad.webp'),415);
 await result(await uploadBytes(reportId,lineId,bytes,'image/png','coffee.png','owner',{'content-length':'10000001'}),413);
 await result(await uploadBytes(reportId,lineId,Buffer.alloc(10000001),'image/png','large.png'),413);
 await result(await uploadBytes(reportId,lineId,Buffer.alloc(0),'image/png','empty.png'),413);
 const huge=await sharp({create:{width:5000,height:5000,channels:3,background:'white'}}).png().toBuffer();await result(await uploadBytes(reportId,lineId,huge,'image/png','huge.png'),415);
 const interactive=await PDFDocument.create();interactive.addPage();interactive.catalog.set(PDFName.of('OpenAction'),PDFString.of('bad'));await result(await uploadBytes(reportId,lineId,Buffer.from(await interactive.save()),'application/pdf','active.pdf'),415);
 const stored=await result(await uploadBytes(reportId,lineId,bytes,'image/png','coffee.png'),201);
 const row=(await query('SELECT * FROM receipts WHERE id=$1',[stored.id])).rows[0];assert.deepEqual(row.original,bytes);assert.equal(row.sha256,createHash('sha256').update(bytes).digest('hex'));assert.equal(row.size,bytes.length);
 const context={params:Promise.resolve({id:stored.id})};
 for(const who of ['owner','manager','finance','admin']){const response=await download(request('/api/receipts/'+stored.id,who),context);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.match(response.headers.get('content-disposition')||'',/attachment/);}
 for(const who of ['peer','unassigned','foreign'])assert.ok([403,404].includes((await download(request('/api/receipts/'+stored.id,who),context)).status));
 assert.equal((await download(request('/api/receipts/'+stored.id,'owner',undefined,{Origin:'https://evil.test'}),context)).status,403);
 await result(await uploadBytes(reportId,lineId,bytes,'image/png','stolen.png','peer'),404);
 const v=await view();assert.equal(v.receipts[0].status,'queued');assert.equal(v.receipts[0].result,null);
});

test('duplicates remain intact, threshold equality blocks missing receipts, reviewer reasons bind current evidence',async()=>{
 const id=await create();let v=await add(id,{merchant:'North Star Coffee',amount:'18.40'});const duplicate=v.lines[0].id;
 assert.ok(v.exceptions.some((e:{type:string})=>e.type==='possible_duplicate'));assert.ok(v.exceptions.some((e:{type:string})=>e.type==='missing_receipt'));
 const image=await readFile(new URL('fixtures/coffee.png',import.meta.url));const legitimate=await sharp(image).jpeg().toBuffer();await result(await uploadBytes(id,duplicate,legitimate,'image/jpeg','different.jpg'),201);v=await view(id);assert.ok(v.exceptions.some((e:{type:string})=>e.type==='possible_duplicate'));assert.ok(!v.exceptions.some((e:{severity:string})=>e.severity==='block'));
 await result(await uploadBytes(id,duplicate,image,'image/png','same.png'),201);v=await view(id);const flag=v.exceptions.find((e:{type:string})=>e.type==='identical_receipt');assert.ok(flag);assert.equal(flag.severity,'block');
 const body={action:'override',reportId:id,version:v.report.version,lineId:duplicate,type:flag.type,evidence:flag.evidence,reason:'Reviewed original; separate allocation, not a second reimbursement'};
 await mutate(body,'owner',403);await mutate(body,'admin',403);await mutate({...body,reason:'   '},'manager',400);await mutate(body,'manager');v=await view(id);assert.ok(v.exceptions.find((e:{type:string})=>e.type==='identical_receipt').decision.reason);
 assert.equal((await view(id)).receipts.length,2);assert.equal((await query('SELECT count(*)::int n FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.company_id=$1 AND l.removed_at IS NULL',[company])).rows[0].n,4);
 await add(id,{lineId:duplicate,merchant:'North Star Coffee',amount:'18.40',notes:'Changed evidence'});await mutate({...body,version:(await view(id)).report.version},'manager',409);
 const threshold=await create();let thresholdView=await add(threshold,{amount:'10.00'});assert.ok(thresholdView.exceptions.some((e:{type:string})=>e.type==='missing_receipt'));
 thresholdView=await add(threshold,{lineId:thresholdView.lines[0].id,amount:'50.01'});assert.ok(thresholdView.exceptions.some((e:{type:string})=>e.type==='category_threshold'));
 const incomplete=await create();const missing=await add(incomplete,{merchant:'',categoryId:'',purpose:'',amount:'',currency:'USD',rate:'',rateDate:''});assert.equal(missing.totalIncomplete,true);assert.ok(missing.exceptions.some((e:{type:string;overridable:boolean})=>e.type==='missing_fields'&&!e.overridable));
});

test('real local OCR extracts expected fields from PNG, JPEG, scanned PDF and text PDF; late jobs never replace edits', {timeout:240000},async()=>{
 // Prior duplicate tests queued other receipts; isolate the worker fixture batch.
 await query("UPDATE receipt_jobs SET status='failed',attempts=3 WHERE company_id=$1",[company]);
 const fixtures=JSON.parse(await readFile(new URL('fixtures/receipts.json',import.meta.url),'utf8')) as {file:string;merchant:string;date:string;amount:string;currency:string}[];
 for(const fixture of fixtures){
  const id=await create(),v=await add(id,{merchant:'User corrected merchant',amount:'99.99'}),line=v.lines[0].id;
  const bytes=await readFile(new URL('fixtures/'+fixture.file,import.meta.url));const mime=fixture.file.endsWith('.png')?'image/png':fixture.file.endsWith('.jpg')?'image/jpeg':'application/pdf';
  const stored=await result(await uploadBytes(id,line,bytes,mime,fixture.file,'owner',{'x-claim-locale':fixture.currency==='USD'?'en-US':'en-GB'}),201);
  assert.equal((await runOcrJobs(1)).ocr,1);const job=(await query('SELECT * FROM receipt_jobs WHERE receipt_id=$1',[stored.id])).rows[0];assert.ok(job.result,JSON.stringify(job));
  const extraction=job.result as Record<string,Candidate>;assert.equal(extraction.merchant.value,fixture.merchant);assert.equal(extraction.amount.value,fixture.amount);assert.equal(extraction.currency.value,fixture.currency);assert.equal(extraction.date.value,fixture.currency==='USD'?'2026-11-22':fixture.file==='coffee.png'?'2026-11-23':fixture.file==='hotel-scan.pdf'?'2026-11-21':'2026-11-20');
  for(const field of ['merchant','date','amount','currency']){assert.ok(extraction[field].confidence>=50,JSON.stringify(extraction));assert.ok(['ok','uncertain'].includes(extraction[field].state));}
  const after=await view(id);assert.equal(after.lines[0].merchant,'User corrected merchant');assert.equal(after.lines[0].original_minor,'9999');assert.equal(after.lines[0].company_minor,'9999');
  console.log('Recognized fixture',fixture.file,JSON.stringify(Object.fromEntries(['merchant','date','amount','currency'].map(k=>[k,extraction[k]]))));
 }
});

test('OCR uses the company currency when a text PDF has an ambiguous dollar symbol',async()=>{
 await query("UPDATE receipt_jobs SET status='failed',attempts=3 WHERE company_id=$1 AND status='queued'",[second]);await query("UPDATE companies SET currency='CAD' WHERE id=$1",[second]);const cadCategory=randomUUID();await query('INSERT INTO categories(id,company_id,name,threshold_minor) VALUES($1,$2,$3,$4)',[cadCategory,second,'CAD travel',10000]);
 const id=await create('foreign'),v=await view(id,'foreign');await mutate({action:'line',reportId:id,version:v.report.version,merchant:'Synthetic Shop',expenseDate:'2026-11-23',categoryId:cadCategory,purpose:'Text PDF currency test',amount:'1.00',currency:'CAD'},'foreign');const line=(await view(id,'foreign')).lines[0];
 const doc=await PDFDocument.create(),page=doc.addPage();page.drawText('SYNTHETIC SHOP',{x:40,y:740});page.drawText('TOTAL $42.00',{x:40,y:710});const bytes=Buffer.from(await doc.save()),receipt=await result(await uploadBytes(id,line.id,bytes,'application/pdf','cad-total.pdf','foreign'),201);
 assert.equal((await runOcrJobs(1)).ocr,1);const job=(await query<{result:{currency:{value:string|null;state:string}}}>('SELECT result FROM receipt_jobs WHERE receipt_id=$1',[receipt.id])).rows[0].result;const currencyContext=(await query('SELECT co.currency,l.company_currency FROM receipts r JOIN companies co ON co.id=r.company_id JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.id=$1',[receipt.id])).rows[0];assert.equal(job.currency.value,'CAD',JSON.stringify(currencyContext));assert.equal(job.currency.state,'uncertain');
});

test('failed/uncertain extraction stays editable, scoped retries are bounded and stale leases recover',async()=>{
 const v=await view(),receipt=v.receipts[0],context={params:Promise.resolve({id:receipt.id})};
 await query("UPDATE receipt_jobs SET status='failed',attempts=1 WHERE receipt_id=$1",[receipt.id]);
 assert.equal((await retry(request('/api/receipts/'+receipt.id+'/ocr','peer',{}),context)).status,404);
 assert.equal((await retry(request('/api/receipts/'+receipt.id+'/ocr','owner',{}, {Origin:'https://evil.test'}),context)).status,403);
 await result(await retry(request('/api/receipts/'+receipt.id+'/ocr','owner',{}),context));
 await query("UPDATE receipt_jobs SET status='running',attempts=3,next_at=now()-interval '1 minute',lease_token=$2 WHERE receipt_id=$1",[receipt.id,randomUUID()]);await runOcrJobs(0);assert.equal((await query('SELECT status FROM receipt_jobs WHERE receipt_id=$1',[receipt.id])).rows[0].status,'failed');
 assert.equal((await retry(request('/api/receipts/'+receipt.id+'/ocr','owner',{}),context)).status,409);
 await add(reportId,{lineId,merchant:'Manual entry after failed extraction',amount:'22.00'});assert.equal((await view()).lines[0].merchant,'Manual entry after failed extraction');
 const uncertain=extractReceipt([{text:'Corner Shop',words:[{text:'Corner',confidence:60},{text:'Shop',confidence:60}]}]);assert.equal(uncertain.merchant.state,'uncertain');assert.equal(uncertain.amount.state,'failed');
 const empty=extractReceipt([]);assert.ok(['merchant','date','amount','currency'].every(field=>empty[field as keyof typeof empty]&&typeof empty[field as keyof typeof empty]==='object'));
});

test('report revisions freeze evidence, approvals lock against replay, and finance batch is immutable and reconciles',async()=>{
 const id=await create();await add(id,{amount:'5.00'});let v=await view(id);const receiptOne=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(321).png().toBuffer(),receiptTwo=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(322).png().toBuffer();await result(await uploadBytes(id,v.lines[0].id,receiptOne,'image/png','First long receipt filename '+('A'.repeat(100)+'.png'),'owner'),201);await result(await uploadBytes(id,v.lines[0].id,receiptTwo,'image/png','Second long receipt filename '+('B'.repeat(100)+'.png'),'owner'),201);v=await view(id);
 const submitted=await mutate({action:'submit',reportId:id,version:v.report.version},'owner');assert.equal(submitted.state,'submitted');assert.equal(submitted.revision,1);
 const frozen=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=1',[id])).rows[0],frozenSnapshot=frozen.snapshot as {lines:{company_minor:string}[]};assert.equal(frozenSnapshot.lines[0].company_minor,'500');assert.equal(frozen.sha256,createHash('sha256').update(stableJson(frozenSnapshot)).digest('hex'));
 v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:0,stage:'manager',decision:'approved'},'manager',409);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);const payload={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'approved'};
 const raced=await Promise.all([POST(request('/api/claims','manager',payload)),POST(request('/api/claims','manager',payload))]);assert.deepEqual(raced.map(x=>x.status).sort(),[200,409]);
 v=await view(id);assert.equal(v.report.state,'finance_review');const financeDecision={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'finance',decision:'approved'};await mutate(financeDecision,'finance');
 assert.equal((await view(id)).report.state,'approved');assert.equal((await mutate({...financeDecision,version:(await view(id)).report.version},'finance',409)).error,'Report is not waiting at this approval stage.');
 const exportRace=await Promise.all([exportPOST(request('/api/export','finance',{})),exportPOST(request('/api/export','finance',{}))]);assert.deepEqual(exportRace.map(r=>r.status).sort(),[200,409]);const created=await result(exportRace.find(r=>r.status===200)!);assert.equal(created.reportCount,1);assert.equal(created.lineCount,1);assert.equal(created.totalMinor,'500');
 const batch=(await query('SELECT * FROM export_batches WHERE id=$1',[created.id])).rows[0],csvBytes=Buffer.from(batch.csv_bytes as Buffer),pdfBytes=Buffer.from(batch.pdf_bytes as Buffer);assert.equal(batch.csv_sha256,createHash('sha256').update(csvBytes).digest('hex'));assert.equal(batch.pdf_sha256,createHash('sha256').update(pdfBytes).digest('hex'));assert.equal(csvBytes.subarray(0,3).toString('hex'),'efbbbf');
 const csvText=csvBytes.toString('utf8');assert.match(csvText,/TOTAL/);assert.match(csvText,/"500","5\.00","EUR"/);const companyAmounts=[...csvText.matchAll(/"(\d+)","(\d+\.\d{2})","EUR"/g)];assert.equal(companyAmounts.slice(0,-1).reduce((sum,m)=>sum+BigInt(m[1]),0n),BigInt(companyAmounts.at(-1)![1]));assert.equal(companyAmounts.at(-1)![2],decimalAmount(companyAmounts.at(-1)![1],'EUR'));const pdfTask=getDocument({data:new Uint8Array(pdfBytes)}),pdfDoc=await pdfTask.promise;let packetText='';for(let page=1;page<=pdfDoc.numPages;page++)packetText+=(await (await pdfDoc.getPage(page)).getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ');assert.match(packetText,/TOTAL 5\.00 EUR/);assert.match(packetText,/First long receipt filename/);assert.match(packetText,/Second long receipt filename/);for(const receipt of [receiptOne,receiptTwo])assert.ok(packetText.includes(createHash('sha256').update(receipt).digest('hex')));assert.match(packetText,/B manager/);assert.match(packetText,/B finance/);assert.match(csvText,/manager:approved:B manager:\d{4}-\d{2}-\d{2}T/);assert.match(csvText,/finance:approved:B finance:\d{4}-\d{2}-\d{2}T/);await pdfTask.destroy();
 const ctx=request(`/api/export?id=${created.id}&format=csv`,'finance');const downloaded=await exportGET(ctx);assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),csvBytes);assert.match(downloaded.headers.get('x-claim-batch')||'',/re-download/);
 assert.equal((await view(id)).report.state,'exported');assert.equal((await exportPOST(request('/api/export','finance',{}))).status,409);
 await mutate({action:'correct',reportId:id,version:(await view(id)).report.version},'finance');v=await view(id);assert.equal(v.report.state,'draft');assert.equal(v.report.revision,2);const correction=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=2',[id])).rows[0];assert.equal(correction.supersedes_id,frozen.id);assert.equal((await query('SELECT decision FROM report_approvals WHERE report_id=$1 AND revision=1 AND stage=\'finance\'',[id])).rows[0].decision,'revoked');
 await add(id,{lineId:v.lines[0].id,amount:'6.00'});v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:v.report.revision},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'finance',decision:'approved'},'finance');const correctedRevision=(await query('SELECT * FROM report_revisions WHERE report_id=$1 AND revision=$2',[id,(await view(id)).report.revision])).rows[0];assert.equal(correctedRevision.supersedes_id,frozen.id);const correctedExport=await result(await exportPOST(request('/api/export','finance',{})));assert.equal(correctedExport.totalMinor,'600');const correctedBatch=(await query<{csv_bytes:Buffer;pdf_bytes:Buffer}>('SELECT csv_bytes,pdf_bytes FROM export_batches WHERE id=$1',[correctedExport.id])).rows[0],correctedCsv=Buffer.from(correctedBatch.csv_bytes).toString('utf8'),correctedPdf=Buffer.from(correctedBatch.pdf_bytes);assert.ok(correctedCsv.includes(String(frozen.id)));assert.match(correctedCsv,/previous_export_batch/);const correctedTask=getDocument({data:new Uint8Array(correctedPdf)}),correctedDoc=await correctedTask.promise;let correctedText='';for(let page=1;page<=correctedDoc.numPages;page++)correctedText+=(await (await correctedDoc.getPage(page)).getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ');assert.match(correctedText,/CORRECTION of revision 1; previously exported in batch .* v1; not an additional claim/);await correctedTask.destroy();
 const old=await exportGET(request(`/api/export?id=${created.id}&format=csv`,'finance'));assert.deepEqual(Buffer.from(await old.arrayBuffer()),csvBytes);
});

test('withdrawal, changes requested and inactive approver reassignment create auditable fresh approval paths',async()=>{
 const id=await create();await add(id,{amount:'4.00'});let v=await view(id);await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:1},'manager');v=await view(id);
 const decision={action:'decide',reportId:id,version:v.report.version,revision:1,stage:'manager',decision:'changes_requested',reason:'Please explain the client meeting.'};await mutate(decision,'manager');assert.equal((await view(id)).report.state,'changes_requested');
 v=await view(id);await mutate({action:'revise',reportId:id,version:v.report.version},'owner');v=await view(id);assert.equal(v.canEdit,true);await mutate({action:'withdraw',reportId:id,version:v.report.version},'owner',409);
 await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);assert.equal(v.report.revision,2);
 const approval=(await query("SELECT id FROM report_approvals WHERE report_id=$1 AND revision=2 AND stage='manager'",[id])).rows[0];await query('UPDATE memberships SET active=false WHERE id=$1',[people.manager.id]);
 await mutate({action:'reassign',reportId:id,version:v.report.version,approvalId:approval.id,approverId:people.admin.id},'finance');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:2},'admin');v=await view(id);
 await mutate({action:'decide',reportId:id,version:v.report.version,revision:2,stage:'manager',decision:'approved'},'admin');assert.equal((await view(id)).report.state,'finance_review');
 const audit=(await query("SELECT count(*)::int n FROM foundation_audit WHERE target=$1 AND action='report.approver.reassigned'",[approval.id])).rows[0].n;assert.equal(audit,1);
 const auditLink=String((await query("SELECT detail FROM report_audit_links WHERE report_id=$1 AND action='approver_reassigned'",[id])).rows[0].detail);assert.match(auditLink,/Inactive approver .* reassigned to .* for manager review/);
 await query('UPDATE memberships SET active=true WHERE id=$1',[people.manager.id]);
 const withdrawn=await create();await add(withdrawn,{amount:'3.00'});v=await view(withdrawn);await mutate({action:'submit',reportId:withdrawn,version:v.report.version},'owner');v=await view(withdrawn);await mutate({action:'withdraw',reportId:withdrawn,version:v.report.version},'owner');v=await view(withdrawn);assert.equal(v.report.state,'draft');assert.equal(v.report.revision,2);assert.equal((await query("SELECT decision FROM report_approvals WHERE report_id=$1 AND revision=1 AND stage='manager'",[withdrawn])).rows[0].decision,'revoked');await mutate({action:'submit',reportId:withdrawn,version:v.report.version},'owner');assert.equal((await view(withdrawn)).report.revision,3);assert.equal((await query("SELECT decision FROM report_approvals WHERE report_id=$1 AND revision=3 AND stage='manager'",[withdrawn])).rows[0].decision,'pending');
 const selfOwned=await create('manager');v=await view(selfOwned,'manager');await mutate({action:'line',reportId:selfOwned,version:v.report.version,merchant:'Synthetic cafe',expenseDate:'2026-11-23',categoryId:category,purpose:'Self approval check',amount:'2.00',currency:'EUR'},'manager');v=await view(selfOwned,'manager');await mutate({action:'submit',reportId:selfOwned,version:v.report.version},'manager');v=await view(selfOwned,'manager');await mutate({action:'start_review',reportId:selfOwned,version:v.report.version,revision:1},'manager',403);
});

test('operations filters, comments and reminders, retry-safe CSV, archive restore and receipt recovery are company-scoped',async()=>{
 const id=await create();const added=await add(id,{amount:'5.00'});lineId=added.lines[0].id;let v=await view(id);
 const today=String((await query('SELECT current_date::text AS day')).rows[0].day);
 await mutate({action:'dueDate',reportId:id,version:v.report.version,dueDate:today},'admin');v=await view(id);assert.equal(String(v.report.due_date).slice(0,10),today);
 const image=await sharp(await readFile(new URL('fixtures/coffee.png',import.meta.url))).resize(321).png().toBuffer();const receipt=await result(await uploadBytes(id,lineId,image,'image/png','recovery.png'),201);
 v=await view(id);for(const flag of v.exceptions.filter((e:{severity:string;decision?:unknown})=>e.severity==='block'&&!e.decision)){assert.equal(flag.overridable,true,JSON.stringify(flag));await mutate({action:'override',reportId:id,version:v.report.version,lineId:flag.lineId,type:flag.type,evidence:flag.evidence,reason:'Reviewed receipt recovery test evidence; approved as a separate legitimate expense'},'manager');v=await view(id);}assert.ok(v.exceptions.filter((e:{severity:string})=>e.severity==='block').every((e:{decision?:{reason:string}})=>Boolean(e.decision?.reason)));
 await mutate({action:'submit',reportId:id,version:v.report.version},'owner');v=await view(id);await mutate({action:'start_review',reportId:id,version:v.report.version,revision:v.report.revision},'manager');v=await view(id);
 const comment=await mutate({action:'comment',reportId:id,version:v.report.version,body:'Please confirm the cost centre.'},'manager',201);assert.ok(comment.commentId);assert.equal((await view(id)).comments[0].body,'Please confirm the cost centre.');assert.equal((await GET(request('/api/claims?id='+id,'peer'))).status,404);
 const filtered=await result(await GET(request(`/api/claims?page=0&size=10&status=manager_review&q=Client&category=${category}`,'manager')));assert.ok(filtered.reports.some((r:{id:string})=>r.id===id));assert.ok(filtered.statusTotals.some((r:{state:string})=>r.state==='manager_review'));
 const tick=await runTick();assert.ok(Number(tick.queued)>=1);assert.equal((await query('SELECT count(*)::int AS n FROM report_due_reminders WHERE report_id=$1 AND due_date=$2',[id,today])).rows[0].n,1);
 v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'manager',decision:'approved'},'manager');v=await view(id);await mutate({action:'decide',reportId:id,version:v.report.version,revision:v.report.revision,stage:'finance',decision:'approved'},'finance');
 await result(await exportPOST(request('/api/export','finance',{})));v=await view(id);await mutate({action:'archive',reportId:id,version:v.report.version},'finance');v=await view(id);assert.equal(v.report.state,'archived');await mutate({action:'restore',reportId:id,version:v.report.version},'finance');v=await view(id);assert.equal(v.report.state,'exported');
 for(const who of ['owner','manager','finance','admin'])assert.equal((await download(request('/api/receipts/'+receipt.id,who),{params:Promise.resolve({id:receipt.id})})).status,200);
 assert.equal((await download(request('/api/receipts/'+receipt.id,'peer'),{params:Promise.resolve({id:receipt.id})})).status,404);assert.equal((await download(request('/api/receipts/'+receipt.id,'foreign'),{params:Promise.resolve({id:receipt.id})})).status,404);
 const downloaded=await download(request('/api/receipts/'+receipt.id,'owner'),{params:Promise.resolve({id:receipt.id})});assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),image);
 const categoryKey='category-import-'+randomUUID(),categoryCsv='name,threshold_minor\nTransport,10000';
 const preview=await result(await importPOST(request('/api/import','admin',{type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(preview.errorCount,0);assert.equal(preview.valid,1);
 assert.equal((await importPOST(request('/api/import','admin',{type:'categories',csv:'name,threshold_minor\nDifferent,100'},{'Idempotency-Key':categoryKey}))).status,409);
 const wideCsv=`name,threshold_minor\n${'X'.repeat(17000)},100`,widePreview=await result(await importPOST(request('/api/import','admin',{type:'categories',csv:wideCsv},{'Idempotency-Key':'wide-import-'+randomUUID()})));assert.equal(widePreview.errorCount,1);
 const applied=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(applied.appliedCount,1);
 const replay=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'categories',csv:categoryCsv},{'Idempotency-Key':categoryKey})));assert.equal(replay.replayed,true);assert.equal((await query("SELECT count(*)::int AS n FROM categories WHERE company_id=$1 AND name='Transport'",[company])).rows[0].n,1);
 const badEmployeeKey='bad-employee-'+randomUUID(),badEmployee=await result(await importPOST(request('/api/import','admin',{type:'employees',csv:'email,role,team_id\nnot-an-email,employee,'},{'Idempotency-Key':badEmployeeKey})));assert.equal(badEmployee.errorCount,1);assert.equal((await importPOST(request('/api/import','admin',{action:'apply',type:'employees',csv:'email,role,team_id\nnot-an-email,employee,'},{'Idempotency-Key':badEmployeeKey}))).status,409);
 const employeeKey='employee-import-'+randomUUID(),employeeCsv=`email,role,team_id\nimport-${randomUUID()}@example.test,employee,`;
 const employeePreview=await result(await importPOST(request('/api/import','admin',{type:'employees',csv:employeeCsv},{'Idempotency-Key':employeeKey})));assert.equal(employeePreview.errorCount,0);const employeeApplied=await result(await importPOST(request('/api/import','admin',{action:'apply',type:'employees',csv:employeeCsv},{'Idempotency-Key':employeeKey})));assert.equal(employeeApplied.appliedCount,1);const employeeReplayResponse=await importPOST(request('/api/import','admin',{action:'apply',type:'employees',csv:employeeCsv},{'Idempotency-Key':employeeKey})),employeeReplayBody=await employeeReplayResponse.json() as {replayed:boolean};assert.equal(employeeReplayBody.replayed,true);
 const expenseReport=await create(),expenseRow=`${expenseReport},Rail tickets,2026-11-20,${category},Client travel,12.34,EUR,1,,false,,Imported safely`,expenseCsv=`report_id,merchant,expense_date,category_id,purpose,amount,currency,rate,rate_date,billable,cost_center_id,notes\n${expenseRow}\n${expenseRow}`;
 const expenseKey='expense-import-'+randomUUID(),expensePreview=await result(await importPOST(request('/api/import','owner',{type:'expenses',csv:expenseCsv},{'Idempotency-Key':expenseKey})));assert.equal(expensePreview.errorCount,0);assert.ok(expensePreview.rows[1].duplicates.length>0);
 await result(await importPOST(request('/api/import','owner',{action:'apply',type:'expenses',csv:expenseCsv},{'Idempotency-Key':expenseKey})));const expenseReplay=await result(await importPOST(request('/api/import','owner',{action:'apply',type:'expenses',csv:expenseCsv},{'Idempotency-Key':expenseKey})));assert.equal(expenseReplay.replayed,true);
 const backup=await result(await backupGET(request('/api/recovery','admin')));assert.equal(backup.format,'claim-company-backup-v1');assert.ok(backup.bytes.some((b:{id:string;sha256:string})=>b.id===receipt.id&&b.sha256));
 const restored=await result(await restorePOST(request('/api/recovery','admin',backup)));assert.equal(restored.restored,true);assert.equal(restored.receiptSha256Verified,Number(restored.counts.receipts));
 const restoredReceipt=(await query('SELECT rec.id,rec.sha256,r.state FROM receipts rec JOIN expense_lines l ON l.company_id=rec.company_id AND l.id=rec.line_id JOIN expense_reports r ON r.company_id=l.company_id AND r.id=l.report_id WHERE rec.company_id=$1 AND rec.sha256=$2',[restored.companyId,receipt.sha256])).rows[0];assert.ok(restoredReceipt);assert.equal(restoredReceipt.state,'exported');
 const otherCompany=request('/api/claims?page=0','admin',undefined,{'x-claim-company':restored.companyId});assert.equal((await GET(otherCompany)).status,200);
});
