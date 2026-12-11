import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { query, getPool } from '../db/client';
import { POST as claimsPOST, GET as claimsGET } from '../app/api/claims/route';
import { POST as receiptPOST } from '../app/api/claims/[reportId]/receipts/route';
import { POST as exportPOST } from '../app/api/export/route';
import { completeSyntheticSignup } from './synthetic-signup';

const origin='http://127.0.0.1:3000';
type ActorSeed={id:string;userId:string;cookie:string;company:string;role:string};
type JsonObject=Record<string,unknown>;
async function responseJson(response:Response,expected=200){const value=await response.json();if(response.status!==expected)throw new Error(`Synthetic seed action failed (${response.status}): ${JSON.stringify(value)}`);return value as JsonObject;}
function apiRequest(path:string,actor:ActorSeed,body?:Record<string,unknown>){return new Request(origin+path,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',cookie:actor.cookie,'x-claim-company':actor.company,...(body?{}:{'sec-fetch-site':'same-origin'})},...(body?{body:JSON.stringify(body)}:{})});}
async function reportView(id:string,actor:ActorSeed){const value=await responseJson(await claimsGET(apiRequest(`/api/claims?id=${id}`,actor)));return {report:value.report as {version:number;revision:number},lines:value.lines as Array<{id:string}>};}
async function action(actor:ActorSeed,body:Record<string,unknown>){return responseJson(await claimsPOST(apiRequest('/api/claims',actor,body)));}

export async function seedSyntheticCompany(){
 const raw=process.env.DATABASE_URL;if(!raw)throw new Error('Set DATABASE_URL to a dedicated local Claim database before running seed:synthetic.');const target=new URL(raw),database=target.pathname.slice(1);if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname)||!/^claim_(test|synthetic)_[a-z0-9_]{1,40}$/.test(database)||target.search||target.hash)throw new Error('Refusing synthetic seed: DATABASE_URL must be a local claim_test_* or claim_synthetic_* database without connection overrides.');
 const company=randomUUID(),category=randomUUID(),center=randomUUID(),suffix=randomUUID().replaceAll('-','').slice(0,12),actors:ActorSeed[]=[],teams=Array.from({length:8},()=>randomUUID());
 await query('INSERT INTO companies(id,name,currency) VALUES($1,$2,\'EUR\')',[company,`Synthetic acceptance ${suffix}`]);
 await query('INSERT INTO company_policy(company_id,receipt_threshold_minor) VALUES($1,100000000)',[company]);
 for(let i=0;i<teams.length;i++)await query('INSERT INTO teams(id,company_id,name) VALUES($1,$2,$3)',[teams[i],company,`Synthetic review team ${i+1}`]);
 await query('INSERT INTO categories(id,company_id,name,threshold_minor) VALUES($1,$2,$3,100000000)',[category,company,'Synthetic meals']);
 await query('INSERT INTO cost_centers(id,company_id,name) VALUES($1,$2,$3)',[center,company,'Synthetic client services']);
 const roles=['admin',...Array.from({length:8},()=> 'manager'),'finance','finance',...Array.from({length:189},()=> 'employee')];
 for(let i=0;i<roles.length;i++){
  const role=roles[i],memberId=randomUUID(),email=`synthetic-${suffix}-${String(i).padStart(3,'0')}@example.test`,name=`Synthetic Person ${String(i+1).padStart(3,'0')}`;
  await query('DELETE FROM auth_rate_limit');await query('DELETE FROM request_limits');
  const signup=await completeSyntheticSignup(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,name,password:'Synthetic-claims-password-123'})}));
  const signupBody=await responseJson(signup),userId=String((signupBody.user as JsonObject).id),cookie=signup.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');if(!cookie)throw new Error('Synthetic signup did not return an authenticated session.');
  // The disposable actor consumed its mail proof locally.
  const recipientKey=createHash('sha256').update('public-enrollment:'+email).digest('base64url');
  await query(`UPDATE delivery_jobs SET status='cancelled',created_at=now()-interval '31 minutes'
    WHERE status='pending' AND starts_with(event_key,'enrollment:') AND split_part(event_key,':',3)=$1`,[recipientKey]);
  await query('INSERT INTO memberships(id,company_id,user_id,role) VALUES($1,$2,$3,$4)',[memberId,company,userId,role]);
  actors.push({id:memberId,userId,cookie,company,role});
  if(role==='employee')await query('INSERT INTO team_members(company_id,team_id,member_id,manager) VALUES($1,$2,$3,false)',[company,teams[(i-11)%teams.length],memberId]);
  if(role==='manager')await query('INSERT INTO team_members(company_id,team_id,member_id,manager) VALUES($1,$2,$3,true)',[company,teams[i-1],memberId]);
 }
 const managers=actors.slice(1,9),finances=actors.slice(9,11),owners=actors.slice(11),fixture=await readFile(new URL('../tests/fixtures/coffee.png',import.meta.url)),reports:string[]=[];
 for(let i=0;i<200;i++){
  const ownerIndex=i%owners.length,owner=owners[ownerIndex],manager=managers[ownerIndex%managers.length],created=await responseJson(await claimsPOST(apiRequest('/api/claims',owner,{action:'create',title:`Synthetic report ${String(i+1).padStart(3,'0')}`})),201),reportId=String(created.id);reports.push(reportId);
  const initial=await reportView(reportId,owner),lineCount=2+(i%4);let version=initial.report.version;
  for(let j=0;j<lineCount;j++){
   await action(owner,{action:'line',reportId,version,lineId:undefined,merchant:`Synthetic merchant ${i+1}-${j+1}`,expenseDate:`2026-${String((i%12)+1).padStart(2,'0')}-${String((i%27)+1).padStart(2,'0')}`,categoryId:category,purpose:`Synthetic client meeting ${i+1}-${j+1}`,billable:false,costCenterId:center,amount:`${(j+1)*2}.00`,currency:'EUR'});version++;
  }
  const detail=await reportView(reportId,owner),firstLine=detail.lines[0].id;const bytes=await sharp(fixture).resize({width:280+i,fit:'inside'}).png().toBuffer();
  const uploadRequest=new Request(`${origin}/api/claims/${reportId}/receipts?lineId=${firstLine}`,{method:'POST',headers:{Origin:origin,cookie:owner.cookie,'x-claim-company':company,'x-claim-version':String(detail.report.version),'x-claim-filename':`synthetic-receipt-${i+1}.png`,'content-type':'image/png'},body:new Uint8Array(bytes)});
  await responseJson(await receiptPOST(uploadRequest,{params:Promise.resolve({reportId})}),201);
  if(i<25)continue;
  let current=await reportView(reportId,owner);await action(owner,{action:'submit',reportId,version:current.report.version});
  if(i<50)continue;
  current=await reportView(reportId,owner);await action(manager,{action:'start_review',reportId,version:current.report.version,revision:current.report.revision});
  if(i<75)continue;
  current=await reportView(reportId,manager);
  if(i<100){await action(manager,{action:'decide',reportId,version:current.report.version,revision:current.report.revision,stage:'manager',decision:'approved'});continue;}
  if(i<125){await action(manager,{action:'decide',reportId,version:current.report.version,revision:current.report.revision,stage:'manager',decision:'changes_requested',reason:'Synthetic request for more detail.'});continue;}
  await action(manager,{action:'decide',reportId,version:current.report.version,revision:current.report.revision,stage:'manager',decision:'approved'});
  if(i<150)continue;
  const financeId=(await query<{approver_id:string}>("SELECT approver_id FROM report_approvals WHERE company_id=$1 AND report_id=$2 AND revision=$3 AND stage='finance'",[company,reportId,current.report.revision])).rows[0]?.approver_id,finance=finances.find(person=>person.id===financeId);if(!finance)throw new Error('Synthetic finance assignment was not found.');
  current=await reportView(reportId,finance);await action(finance,{action:'decide',reportId,version:current.report.version,revision:current.report.revision,stage:'finance',decision:'approved'});
 }
 const exported=await responseJson(await exportPOST(apiRequest('/api/export',finances[0],{})),200);
 const exportedReports=(await query<{id:string}>('SELECT id FROM expense_reports WHERE company_id=$1 AND state=$2 ORDER BY id',[company,'exported'])).rows;
 for(const row of exportedReports.slice(0,5)){const view=await reportView(row.id,finances[0]);await action(finances[0],{action:'archive',reportId:row.id,version:view.report.version});}
 return {company,teams,category,center,actors,reportIds:reports,exportBatchId:String(exported.id)};
}

async function runCli(){
 if(!process.env.BETTER_AUTH_SECRET||process.env.BETTER_AUTH_SECRET.length<32)throw new Error('Set BETTER_AUTH_SECRET (at least 32 characters) before running seed:synthetic.');
 if(!process.env.EMAIL_OUTBOX_KEY||process.env.EMAIL_OUTBOX_KEY.length<32)throw new Error('Set EMAIL_OUTBOX_KEY (at least 32 characters) before running seed:synthetic.');
 const seeded=await seedSyntheticCompany();console.log(`Created ${seeded.reportIds.length} synthetic reports in company ${seeded.company}; export batch ${seeded.exportBatchId}.`);
}
if(process.argv[1]===fileURLToPath(import.meta.url)){try{await runCli();}finally{await getPool().end();}}
