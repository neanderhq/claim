import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import sharp from 'sharp';
import { getPool, getCommentNoticeReservationPool, query } from '../db/client';
import { completeSyntheticSignup } from '../scripts/synthetic-signup';
import { GET, POST } from '../app/api/claims/route';
import { POST as upload } from '../app/api/claims/[reportId]/receipts/route';
import { GET as download } from '../app/api/receipts/[id]/route';
import { GET as exportGET, POST as exportPOST } from '../app/api/export/route';
import { GET as settingsGET, POST as settingsPOST } from '../app/api/settings/route';
import { GET as backupGET, POST as restorePOST } from '../app/api/recovery/route';
import { unseal } from '../server/email';

// Every waiting report must have somebody who can act on it, however small the company is.
const origin='http://127.0.0.1:3000';
process.env.BACKUP_SIGNING_KEY??='test-only-backup-signing-key-32-bytes-minimum';
type Person={id:string;email:string;cookie:string;role:string};
type Team={company:string;people:Record<string,Person>};
let count=0;
async function start(...roles:string[]):Promise<Team> {
  const company=randomUUID(),people:Team['people']={};
  await query('INSERT INTO companies(id,name,currency) VALUES($1,$2,$3)',[company,'Small company','EUR']);
  await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,1000)',[company]);
  await query('INSERT INTO categories(id,company_id,name) VALUES($1,$1,$2)',[company,'Travel']);
  for(const name of roles) {
    await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
    const email=`small-${++count}-${name}@example.test`,role=name.replace(/\d$/,''),id=randomUUID();
    const response=await completeSyntheticSignup(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,name:`Person ${name}`,password:'Synthetic-claims-password-123'})}));
    const cookie=response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; '),{user}=await response.json();
    await query('INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,$4)',[id,company,user.id,role]);
    people[name]={id,email,cookie,role};
  }
  return {company,people};
}
const request=({company,people}:Team,who:string,path:string,body?:unknown)=>new Request(origin+path,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',cookie:people[who].cookie,'x-claim-company':company},...(body?{body:JSON.stringify(body)}:{})});
async function read(response:Response,status=200) {const body=await response.json();assert.equal(response.status,status,JSON.stringify(body));return body;}
const view=async(team:Team,who:string,id:string,status=200)=>read(await GET(request(team,who,'/api/claims?id='+id)),status);
const list=async(team:Team,who:string,queue='')=>read(await GET(request(team,who,'/api/claims'+(queue&&'?queue='+queue))));
const waits=async(team:Team,who:string,id:string)=>{
  const mine=await list(team,who,'mine'),inQueue=mine.reports.some((report:{id:string})=>report.id===id);
  assert.equal(mine.waitingForMeCount>0,mine.reports.length>0);
  return inQueue;
};
/** Sends one action as the page does: with the version that this person sees. */
async function act(team:Team,who:string,id:string,body:Record<string,unknown>,status=200) {
  const {report}=await view(team,who,id);
  return read(await POST(request(team,who,'/api/claims',{reportId:id,version:report.version,revision:report.revision,...body})),status);
}
async function draft(team:Team,who:string,amount='4.00') {
  const {id}=await read(await POST(request(team,who,'/api/claims',{action:'create',title:'Client visit'})),201);
  await act(team,who,id,{action:'line',merchant:'Train',expenseDate:'2026-11-23',categoryId:team.company,purpose:'Client meeting',amount,currency:'EUR'});
  return id as string;
}
const approve=async(team:Team,who:string,id:string,stage:string)=>{
  assert.equal(await waits(team,who,id),true,`${who} should see the ${stage} step waiting`);
  if(stage==='manager')await act(team,who,id,{action:'start_review'});
  assert.equal((await view(team,who,id)).canDecide,true);
  await act(team,who,id,{action:'decide',stage,decision:'approved'});
};
const mailsTo=async(team:Team,who:string)=>(await query<{payload:string}>('SELECT payload FROM delivery_jobs WHERE company_id=$1 AND payload IS NOT NULL ORDER BY created_at',[team.company])).rows.map(row=>unseal(row.payload)).filter(mail=>mail.to===team.people[who].email);
async function finish(team:Team,who:string) {
  const created=await read(await exportPOST(request(team,who,'/api/export',{})));
  return {created,csv:(await query<{csv_bytes:Buffer}>('SELECT csv_bytes FROM export_batches WHERE id=$1',[created.id])).rows[0].csv_bytes.toString('utf8')};
}
beforeEach(async()=>{await query('DELETE FROM request_limits');});
after(async()=>{await Promise.all([getPool().end(),getCommentNoticeReservationPool().end()]);});

test('a company of one approves its own report, clearly marked, until somebody else can',async()=>{
  const team=await start('admin'),id=await draft(team,'admin');
  await act(team,'admin',id,{action:'submit'});
  await approve(team,'admin',id,'manager');
  await approve(team,'admin',id,'finance');
  const {report,approvals}=await view(team,'admin',id);
  assert.equal(report.state,'approved');
  assert.deepEqual(approvals.map((item:{reason:string})=>/Approved by the owner/.test(item.reason)),[true,true]);
  const {csv}=await finish(team,'admin');
  assert.equal(csv.match(/approved by the owner/g)?.length,2);
  assert.equal((await view(team,'admin',id)).report.state,'exported');
  assert.equal((await mailsTo(team,'admin')).length,0,'nobody is written to about their own click');

  // A second reviewer joins while a report waits: the owner may not decide any more, and can pass it on.
  const second=await draft(team,'admin');
  await act(team,'admin',second,{action:'submit'});
  const joined=await start('finance');
  await query('UPDATE memberships SET company_id=$1 WHERE id=$2',[team.company,joined.people.finance.id]);
  team.people.finance=joined.people.finance;
  await act(team,'admin',second,{action:'start_review'},403);
  assert.equal(await waits(team,'admin',second),true);
  const {reviewers,canReassign,approvals:[pending]}=await view(team,'admin',second);
  assert.equal(canReassign,true);
  assert.deepEqual(reviewers.map((item:{name:string})=>item.name),['Person finance']);
  await act(team,'admin',second,{action:'reassign',approvalId:pending.id,approverId:reviewers[0].id});
  await approve(team,'finance',second,'manager');
  await approve(team,'finance',second,'finance');
  assert.equal((await view(team,'admin',second)).report.state,'approved');
});

test('in a company of two the admin does both steps for the other person only',async()=>{
  const team=await start('admin','employee'),id=await draft(team,'employee');
  await act(team,'employee',id,{action:'submit'});
  assert.equal(await waits(team,'employee',id),false);
  await approve(team,'admin',id,'manager');
  await approve(team,'admin',id,'finance');
  const {csv}=await finish(team,'admin');
  assert.doesNotMatch(csv,/approved by the owner/);
  const own=await draft(team,'admin');
  await act(team,'admin',own,{action:'submit'});
  await approve(team,'admin',own,'manager');
  await approve(team,'admin',own,'finance');
  assert.match((await finish(team,'admin')).csv,/approved by the owner/);

  const pair=await start('admin','admin2'),shared=await draft(pair,'admin');
  await act(pair,'admin',shared,{action:'submit'});
  assert.equal(await waits(pair,'admin',shared),false,'with a second reviewer the owner never decides');
  await act(pair,'admin',shared,{action:'start_review'},403);
  await approve(pair,'admin2',shared,'manager');
  await act(pair,'admin',shared,{action:'decide',stage:'finance',decision:'approved'},403);
  await approve(pair,'admin2',shared,'finance');
});

test('in a company of three everybody’s report reaches the export, with two people when there are two',async()=>{
  const team=await start('admin','finance','employee');
  for(const [owner,first,second] of [['employee','admin','finance'],['finance','admin','admin'],['admin','finance','finance']]) {
    const id=await draft(team,owner);
    await act(team,owner,id,{action:'submit'});
    await approve(team,first,id,'manager');
    if(owner==='employee')await act(team,'admin',id,{action:'decide',stage:'finance',decision:'approved'},403);
    await approve(team,second,id,'finance');
  }
  const {batches:none,ready}=await read(await exportGET(request(team,'finance','/api/export')));
  assert.equal(none.length,0);
  assert.deepEqual(ready,[{currency:'EUR',count:3,total_minor:'1200'}]);
  const {created}=await finish(team,'finance');
  assert.equal(created.reportCount,3);
  const {batches}=await read(await exportGET(request(team,'admin','/api/export')));
  assert.equal(batches.length,1);
  assert.equal(batches[0].total_minor,'1200');
  assert.equal(batches[0].created_by_name,'Person finance');
  assert.deepEqual(batches[0].reports.map((item:{owner:string})=>item.owner).sort(),['Person admin','Person employee','Person finance']);
  await read(await exportGET(request(team,'employee','/api/export')),403);
});

test('an administrator passes a waiting review on by name, and nobody else chooses an active reviewer',async()=>{
  const team=await start('admin','manager','manager2','finance','employee'),teamId=randomUUID();
  await query('INSERT INTO teams(id,company_id,name) VALUES($1,$2,$3)',[teamId,team.company,'Team']);
  for(const name of ['manager','employee'])await query('INSERT INTO team_members(company_id,team_id,member_id,manager) VALUES($1,$2,$3,$4)',[team.company,teamId,team.people[name].id,name==='manager']);
  const id=await draft(team,'employee');
  await act(team,'employee',id,{action:'submit'});
  const seen=await view(team,'admin',id),pending=seen.approvals[0];
  assert.equal(pending.approver_id,team.people.manager.id);
  assert.deepEqual(seen.reviewers.map((item:{name:string})=>item.name),['Person admin','Person manager2','Person finance']);
  assert.equal((await view(team,'finance',id)).canReassign,false);
  const pass=(who:string,approverId:string,status=200)=>act(team,who,id,{action:'reassign',approvalId:pending.id,approverId},status);
  await pass('finance',team.people.manager2.id,409);
  await pass('admin',team.people.employee.id,400);
  await pass('admin',team.people.manager2.id);
  assert.equal(await waits(team,'manager2',id),true);
  assert.equal(await waits(team,'manager',id),false);
  await query('UPDATE memberships SET active=false WHERE id=$1',[team.people.manager2.id]);
  assert.equal(await waits(team,'admin',id),true,'a step without a reviewer waits for the administrator');
  await query('UPDATE memberships SET active=true WHERE id=$1',[team.people.manager2.id]);
  await approve(team,'manager2',id,'manager');
  await approve(team,'finance',id,'finance');

  // A person who comes back leads the same team.
  const settings=async()=>read(await settingsGET(request(team,'admin','/api/settings')));
  const change=async(active:boolean,role='manager')=>{
    const person=(await settings()).people.find((item:{id:string})=>item.id===team.people.manager.id);
    await read(await settingsPOST(request(team,'admin','/api/settings',{action:'member',id:person.id,role,active,version:person.version})));
    return (await settings()).assignments.find((item:{member_id:string})=>item.member_id===person.id).manager;
  };
  assert.equal(await change(false),true);
  assert.equal(await change(true),true);
  assert.equal(await change(true,'employee'),false);
});

test('a draft is private until its owner asks for a reason, and private again afterwards',async()=>{
  const team=await start('admin','finance','employee'),id=await draft(team,'employee','25.00');
  const bytes=await sharp({create:{width:20,height:20,channels:3,background:'white'}}).png().toBuffer();
  const version=(await view(team,'employee',id)).report.version,line=(await view(team,'employee',id)).lines[0].id;
  // The receipt goes to a second expense, so the first still needs a reason.
  await act(team,'employee',id,{action:'line',merchant:'Hotel',expenseDate:'2026-11-23',categoryId:team.company,purpose:'Client meeting',amount:'30.00',currency:'EUR'});
  const other=(await view(team,'employee',id)).lines.find((item:{id:string})=>item.id!==line).id;
  const saved=await read(await upload(new Request(`${origin}/api/claims/${id}/receipts?lineId=${other}`,{method:'POST',headers:{Origin:origin,cookie:team.people.employee.cookie,'x-claim-company':team.company,'x-claim-version':String(version+1),'x-claim-filename':'receipt.png','content-type':'image/png'},body:new Uint8Array(bytes)}),{params:Promise.resolve({reportId:id})}),201);
  const receipt=saved.id??(await view(team,'employee',id)).receipts[0].id;
  const open=async(who:string)=>(await download(request(team,who,`/api/receipts/${receipt}`),{params:Promise.resolve({id:receipt})})).status;
  for(const who of ['admin','finance']) {
    await view(team,who,id,404);
    assert.equal((await list(team,who)).count,0);
    assert.equal(await open(who),404);
  }
  assert.equal((await view(team,'employee',id)).canAskReason,true);
  await act(team,'employee',id,{action:'submit'},409);
  await act(team,'employee',id,{action:'ask_reason'});
  await act(team,'employee',id,{action:'ask_reason'},409);
  assert.equal((await view(team,'employee',id)).reasonAsked,true);
  assert.equal((await mailsTo(team,'admin')).filter(mail=>mail.subject.startsWith('A report needs your reason')).length,1);
  assert.equal(await waits(team,'admin',id),true);
  assert.equal(await open('admin'),200);
  const shown=await view(team,'admin',id),item=shown.exceptions.find((entry:{lineId:string;type:string})=>entry.lineId===line&&entry.type==='missing_receipt');
  await act(team,'admin',id,{action:'override',lineId:line,type:item.type,evidence:item.evidence,reason:'The machine gave no receipt.'});
  assert.equal((await mailsTo(team,'employee')).filter(mail=>mail.subject.startsWith('You can send your report')).length,1);
  await view(team,'admin',id,404);
  await act(team,'employee',id,{action:'submit'});
  await view(team,'finance',id);
});

test('only a draft that was never sent can be deleted, with everything in it',async()=>{
  const team=await start('admin','employee'),id=await draft(team,'employee','25.00');
  await act(team,'employee',id,{action:'comment',body:'A note'},201);
  await act(team,'employee',id,{action:'ask_reason'});
  await act(team,'admin',id,{action:'delete'},403);
  await act(team,'employee',id,{action:'delete'});
  await view(team,'employee',id,404);
  assert.equal((await query('SELECT 1 FROM expense_lines WHERE report_id=$1',[id])).rowCount,0);
  const sent=await draft(team,'employee');
  await act(team,'employee',sent,{action:'submit'});
  await act(team,'employee',sent,{action:'delete'},403);
  await act(team,'employee',sent,{action:'withdraw'});
  await view(team,'admin',sent,404);
  assert.equal((await view(team,'employee',sent)).canDelete,false);
  await act(team,'employee',sent,{action:'delete'},409);
});

type Shot={id:string;filename:string;evidence:boolean};
const picture=(background:string)=>sharp({create:{width:12,height:16,channels:3,background}}).png().toBuffer();
async function attach(team:Team,who:string,id:string,bytes:Buffer,filename:string,status=201,at=0) {
  const {report,lines}=await view(team,who,id);
  return read(await upload(new Request(`${origin}/api/claims/${id}/receipts?lineId=${lines[at].id}`,{method:'POST',headers:{Origin:origin,cookie:team.people[who].cookie,'x-claim-company':team.company,'x-claim-version':String(report.version),'x-claim-filename':encodeURIComponent(filename),'Content-Type':'image/png'},body:new Uint8Array(bytes)}),{params:Promise.resolve({reportId:id})}),status);
}
const flags=async(team:Team,who:string,id:string)=>(await view(team,who,id)).exceptions.map((item:{type:string})=>item.type).sort();
const stored=async(id:string)=>(await query('SELECT line_id FROM receipts WHERE id=$1',[id])).rows[0];

test('the owner deletes a receipt by mistake while the report can be changed, and every check follows',async()=>{
  const team=await start('admin','manager','finance','employee','employee2'),bytes=await picture('teal');
  const id=await draft(team,'employee','20.00'),other=await draft(team,'employee2','30.00');
  const first=await attach(team,'employee',id,bytes,'first.png');
  assert.deepEqual(await flags(team,'employee',id),[]);
  // Twice on one expense: it says so, and deleting one is enough.
  const twice=await attach(team,'employee',id,bytes,'twice.png');
  const [here]=(await view(team,'employee',id)).exceptions;
  assert.deepEqual([here.type,here.here,here.message],['identical_receipt',true,'The same file is on this expense more than once.']);
  await query("UPDATE receipt_jobs SET status='running',attempts=1,lease_token=$2 WHERE receipt_id=$1",[twice.id,randomUUID()]);
  const remove={action:'remove_receipt',receiptId:twice.id};
  for(const who of ['admin','manager','finance','employee2'])assert.equal((await POST(request(team,who,'/api/claims',{...remove,reportId:id,version:1}))).status,404);
  assert.ok(await stored(twice.id));
  // A double click and a second window that is behind: each gets a plain answer, and it happens once.
  const {report:{version}}=await view(team,'employee',id);
  const answers=await Promise.all([version,version,1].map(async value=>(await POST(request(team,'employee','/api/claims',{...remove,reportId:id,version:value}))).status));
  assert.deepEqual(answers,[200,200,200]);
  assert.equal(await stored(twice.id),undefined);
  assert.equal((await query('SELECT id FROM receipt_jobs WHERE receipt_id=$1',[twice.id])).rowCount,0);
  const after=await view(team,'employee',id);
  assert.equal(after.report.version,version+1);
  assert.deepEqual(after.exceptions,[]);
  assert.deepEqual(after.receipts.map((item:Shot)=>item.id),[first.id]);
  assert.deepEqual(after.removedReceipts.map((item:Shot)=>item.filename),['twice.png']);
  await act(team,'employee',id,{...remove,receiptId:randomUUID()},404);
  // The same file on two reports: both are marked until one lets go, and a request for a reason ends.
  await attach(team,'employee2',other,bytes,'colleague.png');
  assert.deepEqual([await flags(team,'employee',id),await flags(team,'employee2',other)],[['identical_receipt'],['identical_receipt']]);
  const [elsewhere]=(await view(team,'employee2',other)).exceptions;
  assert.deepEqual([elsewhere.here,elsewhere.message],[false,'This receipt was already added to another expense in your company.']);
  await act(team,'employee2',other,{action:'ask_reason'});
  assert.equal((await view(team,'employee2',other)).reasonAsked,true);
  await act(team,'employee2',other,{...remove,receiptId:first.id},404);
  await act(team,'employee',id,{...remove,receiptId:first.id});
  assert.deepEqual([await flags(team,'employee',id),await flags(team,'employee2',other)],[['missing_receipt'],[]]);
  assert.equal((await view(team,'employee2',other)).reasonAsked,false);
  // The same file may be added again.
  await act(team,'employee2',other,{...remove,receiptId:(await view(team,'employee2',other)).receipts[0].id});
  await attach(team,'employee',id,bytes,'again.png');
  assert.deepEqual(await flags(team,'employee',id),[]);
});

test('a receipt cannot be deleted after sending, and a sent file stays as evidence',async()=>{
  const team=await start('admin','manager','finance','employee'),id=await draft(team,'employee','20.00'),bytes=await picture('olive');
  const sent=await attach(team,'employee',id,bytes,'sent.png'),remove={action:'remove_receipt',receiptId:sent.id};
  await act(team,'employee',id,{action:'submit'});
  await act(team,'employee',id,remove,403);
  const [reviewer]=(await view(team,'admin',id)).approvals,manager=Object.entries(team.people).find(([,person])=>person.id===reviewer.approver_id)![0];
  await act(team,manager,id,{action:'start_review'});
  for(const who of ['employee',manager,'admin','finance'])await act(team,who,id,remove,403);
  await act(team,manager,id,{action:'decide',stage:'manager',decision:'changes_requested',reason:'Wrong picture'});
  await act(team,'employee',id,remove,403);
  await act(team,'employee',id,{action:'revise'});
  await act(team,manager,id,remove,403);
  const frozen=async()=>(await query<{snapshot:{receipts:Shot[]};sha256:string}>('SELECT snapshot,sha256 FROM report_revisions WHERE report_id=$1 ORDER BY revision',[id])).rows,before=await frozen();
  assert.equal((await view(team,'employee',id)).receipts[0].evidence,true);
  await act(team,'employee',id,remove);
  const open=await view(team,'employee',id);
  assert.deepEqual([open.receipts,open.lines.length,open.totalMinor,open.exceptions.map((item:{type:string})=>item.type)],[[],1,'2000',['missing_receipt']]);
  assert.ok(await stored(sent.id));
  assert.deepEqual(await frozen(),before);
  assert.equal((await download(request(team,'employee','/api/receipts/'+sent.id),{params:Promise.resolve({id:sent.id})})).status,404);
  // Out of the duplicate check as well; and what the cleanup of the administrator may take stays the same.
  const right=await attach(team,'employee',id,bytes,'right.png');
  assert.deepEqual(await flags(team,'employee',id),[]);
  await read(await settingsPOST(request(team,'admin','/api/settings',{action:'reclaimDraftReceipts',confirm:true})));
  assert.ok(await stored(sent.id));
  // A value was taken from this one, so its source stays; the value stays too.
  const {lines:[line]}=await view(team,'employee',id);
  await query("INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values,source,receipt_id,field,confidence,state) SELECT $1,company_id,id,entered_by,'{}','ocr',$2,'amount',95,'ok' FROM expense_lines WHERE id=$3",[randomUUID(),right.id,line.id]);
  await act(team,'employee',id,{...remove,receiptId:right.id});
  assert.equal((await stored(right.id)).line_id,(await stored(sent.id)).line_id);
  assert.equal((await view(team,'employee',id)).totalMinor,'2000');
  // A backup of all this can be restored.
  const backup=await backupGET(request(team,'admin','/api/recovery'));
  assert.equal(backup.status,200);
  const restored=await read(await restorePOST(new Request(origin+'/api/recovery',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',cookie:team.people.admin.cookie,'x-claim-company':team.company},body:await backup.text()})));
  assert.equal((await query('SELECT id FROM receipts WHERE company_id=$1',[restored.companyId])).rowCount,2);
  await attach(team,'employee',id,await picture('navy'),'new.png');
  await act(team,'employee',id,{action:'submit'});
  assert.deepEqual((await frozen())[1].snapshot.receipts.map(item=>item.filename),['new.png']);
});
