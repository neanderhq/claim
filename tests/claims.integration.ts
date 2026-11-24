import assert from 'node:assert/strict';
import { before, after, beforeEach, test } from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { query, getPool } from '../db/client';
import { POST as authPOST } from '../app/api/auth/[...all]/route';
import { GET, POST } from '../app/api/claims/route';
import { POST as upload } from '../app/api/claims/[reportId]/receipts/route';
import { GET as download } from '../app/api/receipts/[id]/route';
import { POST as retry } from '../app/api/receipts/[id]/ocr/route';
import { runOcrJobs } from '../server/ocr';
import { extractReceipt, type Candidate } from '../server/ocr-extract';
import { amountMinor, convertExpense, exponent, rateScaled, roundHalfEven, normalizeMerchant, calendarDate, MAX_MINOR } from '../lib/expense-money';
const origin='http://127.0.0.1:3000';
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
 const version=(await view(id)).report.version;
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
 assert.equal(amountMinor('0.005','EUR'),0n);assert.equal(amountMinor('0.015','EUR'),2n);assert.equal(amountMinor('1.005','EUR'),100n);assert.equal(amountMinor('1.015','EUR'),102n);
 assert.equal(amountMinor('0.500000000000000001','JPY'),1n);assert.equal(amountMinor('0.500000000000000000','JPY'),0n);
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

test('draft reports persist every line field and freeze decimal FX, date, exponents and conversion',async()=>{
 reportId=await create();let v=await add(reportId,{currency:'BHD',amount:'1.234',rate:'2.000000000001',rateDate:'2026-11-23'});lineId=v.lines[0].id;
 const line=v.lines[0];assert.equal(line.original_minor,'1234');assert.equal(line.company_minor,'247');assert.equal(line.rate_scaled,'2000000000001');assert.equal(line.rate_precision,12);assert.equal(line.rounding,'half-even');assert.equal(line.original_amount,'1.234');assert.equal(line.original_exponent,3);assert.equal(line.company_exponent,2);assert.equal(line.rate_date.slice(0,10),'2026-11-23');assert.equal(line.entered_by,people.owner.userId);assert.equal(line.category_id,category);assert.equal(line.cost_center_id,center);assert.equal(line.billable,true);assert.equal(line.notes,'No real expense');assert.equal(line.purpose,'Client meeting');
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
 assert.equal((await query('SELECT count(*)::int n FROM receipts WHERE company_id=$1',[company])).rows[0].n,3);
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
