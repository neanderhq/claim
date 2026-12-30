import { randomUUID, createHash, type Hash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { actor, expenseNotes, HttpError, jsonBody, optionalText, text, uuid, sameOrigin, limit, type Actor } from './http';
import { receiptIsEvidence } from './receipt-evidence';
import { transaction } from './transaction';
import { appOrigin, receiptCapacityMultiplier } from './config';
import { amountMinor, convertExpense, decimalAmount, exponent, rateScaled, calendarDate, normalizeMerchant, stableJson } from '../lib/expense-money';
import { inspectReceipt, receiptBody, withReceiptUpload } from './receipts';
import { financeNoticePrefix, queueApprovalNotice, queueEmail, remainingApprovalNoticeCapacity, retireApprovalNotices } from './email';
import { assertWritable } from './company-writable';
import { financeReviewer, managerReviewer, onlyReviewer, openReasonRequest, reportVisibility, reviewersFor, waitingFor } from './reviewer-assignment';
import { commentNoticeCapacity, pendingCommentNotices } from './comment-notices';

const RECEIPT_LINE_COUNT_LIMIT = 10;
const RECEIPT_LINE_BYTE_LIMIT = 30_000_000;
const RECEIPT_COMPANY_COUNT_LIMIT = 1_000;
const RECEIPT_COMPANY_BYTE_LIMIT = 100_000_000;
const RECEIPT_MEMBER_COUNT_LIMIT = 500;
const RECEIPT_MEMBER_BYTE_LIMIT = 50_000_000;
const COMMENT_PAGE_SIZE = 50;
const REPORT_COMMENT_LIMIT = 500;
const REPORT_COMMENT_EDIT_LIMIT = 1_000;
export const expenseEditTextLimits = {
  merchant:160, expenseDate:10, categoryId:120, purpose:2000, costCenterId:120,
  notes:4000, amount:40, currency:3, rate:40, rateDate:10,
} as const;
type Row=Record<string,unknown>;
async function claimActor(request:Request) {
  const a=await actor(request);
  const expectedMember=request.headers.get('x-claim-member');
  if(expectedMember!==null && expectedMember!==a.id)throw new HttpError(403,'Your Neander Expense Management account has changed.', 'account');
  if(request.method==='GET'){
    const origin=request.headers.get('origin');
    if(origin) sameOrigin(request);
    else {
      const referer=request.headers.get('referer');
      if(request.headers.get('sec-fetch-site')!=='same-origin' || !referer || new URL(referer).origin!==appOrigin())throw new HttpError(403,'Open this receipt or report from Neander Expense Management.');
    }
    await limit(`claim-read:${a.id}`,120);
  }
  return a;
}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function current(c:PoolClient,a:Actor){const found=await c.query('SELECT role FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND active',[a.id,a.company_id,a.user_id]);if(!found.rowCount)throw new HttpError(403,'Company access is no longer active.', 'company');return {...a,role:found.rows[0].role} as Actor;}
async function companyLock(c:PoolClient,a:Actor){await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[a.company_id]);return current(c,a);}
export async function scopedReport(c:PoolClient,a:Actor,id:string,edit=false) {
  const result=await c.query(`SELECT r.* FROM expense_reports r WHERE r.company_id=$1 AND r.id=$2 AND ${reportVisibility('$3','$4')}`,[a.company_id,id,a.id,a.role]);
  const report=result.rows[0];if(!report)throw new HttpError(404,'Report not found.', 'report');
  if(edit && (report.owner_id!==a.id || report.state!=='draft'))throw new HttpError(403,'Only the owner can edit a draft report.');
  return report;
}
function version(report:Row,value:unknown){if(report.version!==value)throw new HttpError(409,'Report changed. Reload before saving.');}
async function bump(c:PoolClient,id:string){await c.query('UPDATE expense_reports SET version=version+1,updated_at=now() WHERE id=$1',[id]);}
async function audit(c:PoolClient,a:Actor,action:string,target:string){await c.query('INSERT INTO foundation_audit(id,company_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,a.user_id,action,target]);}
function date(value:unknown){try{return calendarDate(value);}catch(e){throw new HttpError(400,(e as Error).message);}}
function money(body:Row,company:string) {
  try{
    const currency=typeof body.currency==='string'?body.currency:company,originalExponent=exponent(currency),companyExponent=exponent(company);
    const minor=body.amount===undefined||body.amount===''?null:amountMinor(text(body.amount,'Amount',40),currency);
    const rate=currency===company?'1':body.rate===undefined||body.rate===null||body.rate===''?null:text(body.rate,'Rate',40);
    const scaled=rate===null?null:rateScaled(rate),rateDate=currency===company||rate===null?null:date(body.rateDate);
    const companyMinor=minor===null||rate===null||(currency!==company&&!rateDate)?null:convertExpense(minor,rate,currency,company);
    return {currency,originalExponent,companyExponent,minor:minor?.toString()??null,originalAmount:minor===null?null:decimalAmount(minor,currency),rate,scaled:scaled?.toString()??null,rateDate,companyMinor:companyMinor?.toString()??null};
  }catch(e){if(e instanceof HttpError)throw e;throw new HttpError(400,(e as Error).message);}
}
export type Exception={lineId:string;type:string;severity:'block'|'warning';message:string;evidence:string;overridable:boolean;here?:boolean;decision?:Row};
async function exceptions(c:PoolClient,a:Actor,report:Row,lines:Row[],receipts:Row[],signal?:AbortSignal,decidedOnly=false) {
  const read = <T extends Row>(sql:string,params:unknown[]=[])=>{
    signal?.throwIfAborted();
    return c.query<T>(sql,params);
  };
  const policy=(await read<{receipt_threshold_minor:string;version:number}>('SELECT receipt_threshold_minor,version FROM company_policy WHERE company_id=$1',[a.company_id])).rows[0];
  const decisions=(await read('SELECT d.*,(SELECT u.name FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=d.company_id AND m.id=d.actor_id) AS actor_name FROM expense_exception_decisions d WHERE d.company_id=$1 AND d.line_id IN (SELECT id FROM expense_lines WHERE report_id=$2 AND company_id=$1) ORDER BY d.created_at DESC',[a.company_id,report.id])).rows;
  const decidedLineIds=new Set(decisions.map(decision=>decision.line_id));
  const reviewedLines=decidedOnly?lines.filter(line=>decidedLineIds.has(line.id)):lines;
  if(reviewedLines.length===0)return {exceptions:[],history:decisions};
  const lineLookup=new Map(reviewedLines.map(line=>[String(line.id),line]));
  const lineIds=[...lineLookup.keys()];
  const categories=(await read<{id:string;threshold_minor:string|null}>('SELECT id,threshold_minor FROM categories WHERE company_id=$1 AND id=ANY($2::uuid[])',
    [a.company_id,reviewedLines.map(line=>line.category_id).filter(Boolean)])).rows;
  const categoryThresholds=new Map(categories.map(({id,threshold_minor})=>[id,{threshold_minor}]));
  function evidenceFields(line:Row){
    return {line,receipts:receipts.filter(r=>r.line_id===line.id).map(r=>[r.id,r.sha256]),policy};
  }
  async function relatedEvidence(statement:string,params:unknown[]){
    const evidence=new Map<string,string>();
    let current:{lineId:string;hash:Hash}|undefined;
    const finish=()=>{
      if(current)evidence.set(current.lineId,current.hash.update(']}').digest('hex'));
    };
    await read(`DECLARE claim_related_evidence NO SCROLL CURSOR FOR ${statement}`,params);
    while(true){
      const {rows}=await read<{line_id:string;id:string}>('FETCH FORWARD 128 FROM claim_related_evidence');
      for(const {line_id:lineId,id} of rows){
        // Keep the exact existing JSON digest so saved decisions remain valid.
        if(current?.lineId!==lineId){
          finish();
          const fields=JSON.stringify(evidenceFields(lineLookup.get(lineId)!));
          current={lineId,hash:createHash('sha256').update(fields.slice(0,-1)).update(',"details":[')};
        }else current.hash.update(',');
        current.hash.update(JSON.stringify({id}));
      }
      if(rows.length<128)break;
    }
    finish();
    await read('CLOSE claim_related_evidence');
    return evidence;
  }
  const duplicateLineIds=reviewedLines.filter(line=>line.normalized_merchant&&line.expense_date&&line.company_minor!==null)
    .map(line=>line.id);
  const duplicates=duplicateLineIds.length?await relatedEvidence(`SELECT source.id AS line_id, other.id
    FROM expense_lines source JOIN expense_lines other ON other.company_id=source.company_id AND other.id<>source.id
      AND other.normalized_merchant=source.normalized_merchant AND other.expense_date=source.expense_date
      AND other.company_minor=source.company_minor AND other.removed_at IS NULL
    JOIN expense_reports r ON r.company_id=other.company_id AND r.id=other.report_id
    WHERE source.company_id=$1 AND r.owner_id=$2 AND source.id=ANY($3::uuid[])
    ORDER BY source.id,other.id`,[a.company_id,report.owner_id,duplicateLineIds]):new Map<string,string>();
  const identicalReceipts=await relatedEvidence(`SELECT DISTINCT own.line_id,other.id
    FROM receipts own JOIN receipts other ON other.company_id=own.company_id AND other.sha256=own.sha256 AND other.id<>own.id
    JOIN expense_lines line ON line.company_id=other.company_id AND line.id=other.line_id AND line.removed_at IS NULL
    WHERE own.company_id=$1 AND own.line_id=ANY($2::uuid[]) ORDER BY own.line_id,other.id`,[a.company_id,lineIds]);
  const elsewhere=new Set(identicalReceipts.size?(await read<{line_id:string}>(`SELECT DISTINCT own.line_id
    FROM receipts own JOIN receipts other ON other.company_id=own.company_id AND other.sha256=own.sha256 AND other.line_id<>own.line_id
    JOIN expense_lines line ON line.company_id=other.company_id AND line.id=other.line_id AND line.removed_at IS NULL
    WHERE own.company_id=$1 AND own.line_id=ANY($2::uuid[])`,[a.company_id,[...identicalReceipts.keys()]])).rows.map(row=>row.line_id):[]);
  const result:Exception[]=[];
  for(const line of reviewedLines){
    const lineId=String(line.id);
    const evidenceFor=(details:unknown)=>digest({...evidenceFields(line),details});
    function add(type:string,message:string,severity:'block'|'warning',overridable:boolean,evidence:string){
      result.push({lineId,type,severity,message,overridable,evidence,decision:decisions.find(d=>d.line_id===line.id&&d.type===type&&d.evidence===evidence)});
    }
    const missing=['merchant','expense_date','category_id','purpose'].filter(k=>!line[k]);
    if(line.original_minor===null||BigInt(String(line.original_minor))<=0n)missing.push('positive amount');
    if(line.company_minor===null)missing.push('exchange rate and rate date');
    if(missing.length)add('missing_fields',`Complete: ${missing.join(', ')}.`,'block',false,evidenceFor(missing));
    const category=typeof line.category_id==='string'?categoryThresholds.get(line.category_id):undefined;
    if(line.company_minor!==null){
      if(!receipts.some(r=>r.line_id===line.id)&&BigInt(String(line.company_minor))>=BigInt(policy.receipt_threshold_minor))add('missing_receipt','A receipt is required at or above the company threshold.','block',true,evidenceFor(policy));
      if(category?.threshold_minor!==null&&category?.threshold_minor!==undefined&&BigInt(String(line.company_minor))>BigInt(category.threshold_minor))add('category_threshold','Amount exceeds the category review threshold.','block',true,evidenceFor(category));
      if(line.normalized_merchant&&line.expense_date){
        const matches=duplicates.get(lineId);
        if(matches)add('possible_duplicate','Another expense by this employee has the same merchant, date and company amount. Review both; neither has been deleted.','warning',true,matches);
      }
    }
    const matches=identicalReceipts.get(lineId);
    if(matches){
      const here=!elsewhere.has(lineId);
      add('identical_receipt',here?'The same file is on this expense more than once.':'This receipt was already added to another expense in your company.','block',true,matches);
      result.at(-1)!.here=here;
    }
  }
  return {exceptions:result,history:decisions};
}
async function activeExpenseLines(c:PoolClient,companyId:string,reportId:string,signal?:AbortSignal){
  signal?.throwIfAborted();
  return (await c.query('SELECT * FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND removed_at IS NULL ORDER BY id',[companyId,reportId])).rows;
}
async function reportReview(c:PoolClient,a:Actor,report:Row,includeReceiptJobs=false){
  const lines=await activeExpenseLines(c,a.company_id,String(report.id));
  const jobColumns=includeReceiptJobs?`,j.id AS job_id,j.status,j.attempts,j.result,j.last_error,j.locale,${receiptIsEvidence} AS evidence`:'';
  const jobJoin=includeReceiptJobs?'LEFT JOIN receipt_jobs j ON j.company_id=r.company_id AND j.receipt_id=r.id':'';
  const receipts=(await c.query(`SELECT r.id,r.line_id,r.filename,r.mime,r.size,r.sha256${jobColumns}
    FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id JOIN expense_reports report ON report.company_id=l.company_id AND report.id=l.report_id ${jobJoin}
    WHERE r.company_id=$1 AND l.report_id=$2 AND l.removed_at IS NULL ORDER BY r.created_at`,[a.company_id,report.id])).rows;
  const review=await exceptions(c,a,report,lines,receipts);
  return {lines,receipts,...review};
}
async function commentPage(c:PoolClient,a:Actor,report:Row,before:string|null){
  // Resolve the cursor in SQL to keep the database timestamp's full precision.
  const cursor=before===null?'':`AND (cm.created_at,cm.id) < (
    SELECT anchor.created_at,anchor.id FROM report_comments anchor
    WHERE anchor.company_id=$1 AND anchor.report_id=$2 AND anchor.id=$6
  )`;
  const {rows}=await c.query<{id:string}>(`WITH page AS MATERIALIZED (
    SELECT cm.* FROM report_comments cm WHERE cm.company_id=$1 AND cm.report_id=$2 ${cursor}
    ORDER BY cm.created_at DESC,cm.id DESC LIMIT $5
  )
  SELECT cm.id,CASE WHEN cm.removed_at IS NULL THEN cm.body ELSE NULL END AS body,
    cm.removed_at,cm.created_at,u.name AS author,cm.author_id,(cm.author_id=$3 OR $4='admin') AS "canManage",
    EXISTS(SELECT 1 FROM report_comment_history h WHERE h.company_id=cm.company_id
      AND h.report_id=cm.report_id AND h.action='edited' AND h.comment_id=cm.id) AS edited
  FROM page cm JOIN memberships m ON m.company_id=cm.company_id AND m.id=cm.author_id
  JOIN auth_user u ON u.id=m.user_id ORDER BY cm.created_at DESC,cm.id DESC`,
  [a.company_id,report.id,a.id,a.role,COMMENT_PAGE_SIZE+1,...(before===null?[]:[before])]);
  const comments=rows.slice(0,COMMENT_PAGE_SIZE).reverse();
  return {comments,olderCommentsBefore:rows.length>COMMENT_PAGE_SIZE?comments[0].id:null};
}
async function details(c:PoolClient,a:Actor,report:Row,before:string|null){
  const {lines,receipts,...review}=await reportReview(c,a,report,true);
  const approvals=(await c.query('SELECT ap.*,m.user_id,m.active,u.name AS approver_name FROM report_approvals ap JOIN memberships m ON m.company_id=ap.company_id AND m.id=ap.approver_id JOIN auth_user u ON u.id=m.user_id WHERE ap.company_id=$1 AND ap.report_id=$2 AND ap.revision=$3 AND ap.decision NOT IN (\'reassigned\',\'revoked\') ORDER BY ap.created_at,ap.stage DESC',[a.company_id,report.id,report.revision])).rows;
  const removedReceipts=(await c.query("SELECT id,detail AS filename,created_at FROM report_audit_links WHERE company_id=$1 AND report_id=$2 AND action='receipt_removed' ORDER BY created_at DESC,id LIMIT 50",[a.company_id,report.id])).rows;
  const thread=await commentPage(c,a,report,before);
  const can=await reviewRights(c,a,report),reviewing=['admin','manager','finance'].includes(a.role),isOwner=report.owner_id===a.id;
  const pending=approvals.find(x=>x.decision==='pending'),waiting=['submitted','manager_review','finance_review'].includes(String(report.state))&&Boolean(pending);
  // Only finance may pass on a step whose reviewer left. An administrator may pass on any waiting step.
  const canReassign=waiting&&(a.role==='admin'||(a.role==='finance'&&!pending!.active));
  const reviewers=canReassign?(await reviewersFor(c,a.company_id,String(report.id),pending!.stage)).filter(x=>x.id!==pending!.approver_id||!pending!.active).map(({id,name,role})=>({id,name,role})):[];
  const canExport=['finance','admin'].includes(a.role);
  const financeExports=canExport ? (await c.query(
    "SELECT id,version FROM export_batches WHERE company_id=$1 AND report_revision_ids @> jsonb_build_array(jsonb_build_object('reportId',$2::text)) ORDER BY version DESC",
    [a.company_id,report.id],
  )).rows : [];
  const owner=(await c.query('SELECT u.name FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND m.id=$2',[a.company_id,report.owner_id])).rows[0];
  const reasonsNeeded=review.exceptions.some(item=>item.severity==='block'&&item.overridable&&!item.decision);
  return {report:{...report,owner_name:owner?.name??''},lines,receipts,removedReceipts,approvals,...thread,financeExports,...review,totalMinor:lines.reduce((n,l)=>n+BigInt(l.company_minor??'0'),0n).toString(),totalIncomplete:lines.some(l=>l.company_minor===null),isOwner,
    canEdit:isOwner&&report.state==='draft',canDelete:isOwner&&report.state==='draft'&&report.revision===0,
    canOverride:reviewing&&(!isOwner||can.alone),reasonAsked:can.asked,canAskReason:isOwner&&report.state==='draft'&&reasonsNeeded&&!can.asked&&!can.alone,
    canStartReview:report.state==='submitted'&&can.manager,canDecide:(report.state==='manager_review'&&can.manager)||can.finance,
    canReassign:reviewers.length>0,reviewers,canExport,canCorrect:canExport&&['approved','exported'].includes(String(report.state)),canArchive:canExport&&report.state==='exported',canRestore:canExport&&report.state==='archived'};
}
/** What this member may do about this report, decided by the same rules as the waiting list. */
async function reviewRights(c:PoolClient,a:Actor,report:Row){
  const {rows:[can]}=await c.query<{manager:boolean;finance:boolean;alone:boolean;asked:boolean}>(`SELECT ${managerReviewer('$3::uuid','$4')} AS manager,${financeReviewer('$3::uuid','$4')} AS finance,
    ($4='admin' AND ${onlyReviewer('$3::uuid')}) AS alone,${openReasonRequest()} AS asked FROM expense_reports r WHERE r.company_id=$1 AND r.id=$2`,[a.company_id,report.id,a.id,a.role]);
  return can;
}
export async function refreshExceptionEvidence(c:PoolClient,a:Actor,report:Row){const view=await reportReview(c,a,report);for(const item of view.exceptions)await c.query('UPDATE expense_exception_decisions SET evidence=$1 WHERE company_id=$2 AND line_id=$3 AND type=$4',[item.evidence,a.company_id,item.lineId,item.type]);}
async function reviewDecidedLines(c:PoolClient,a:Actor,report:{id:string;owner_id:string},signal?:AbortSignal){
  const lines=await activeExpenseLines(c,a.company_id,report.id,signal);
  signal?.throwIfAborted();
  const receipts=(await c.query(
    'SELECT r.id,r.line_id,r.sha256 FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.company_id=$1 AND l.report_id=$2 AND l.removed_at IS NULL ORDER BY r.created_at',
    [a.company_id,report.id],
  )).rows;
  return exceptions(c,a,report,lines,receipts,signal,true);
}
export async function currentDecisionIds(c:PoolClient,a:Actor,report:{id:string;owner_id:string},signal?:AbortSignal){
  const review=await reviewDecidedLines(c,a,report,signal);
  return review.exceptions.flatMap(item=>item.decision?.id?[String(item.decision.id)]:[]);
}
export async function refreshExceptionEvidenceForDecisions(c:PoolClient,a:Actor,report:{id:string;owner_id:string},decisionIds:string[]){
  const review=await reviewDecidedLines(c,a,report);
  for(const item of review.exceptions)await c.query('UPDATE expense_exception_decisions SET evidence=$1 WHERE company_id=$2 AND line_id=$3 AND type=$4 AND id=ANY($5::uuid[])',[item.evidence,a.company_id,item.lineId,item.type,decisionIds]);
}
export async function listReports(request:Request){
  const a=await claimActor(request),params=new URL(request.url).searchParams,id=params.get('id');
  return transaction(async c=>{
    const member=await current(c,a);
    if(id){
      const report=await scopedReport(c,member,uuid(id)),before=params.get('commentsBefore');
      return Response.json(await details(c,member,report,before===null?null:uuid(before)));
    }
    const page=Number(params.get('page')??'0'),size=Number(params.get('size')??'50');if(!Number.isSafeInteger(page)||page<0||page>100000||!Number.isSafeInteger(size)||size<1||size>100)throw new HttpError(400,'Choose a valid report page and page size.');
    const status=[...new Set((params.get('status')||'').split(',').filter(Boolean))],search=params.get('q')?.trim()||'',category=params.get('category')||'',from=params.get('from')||'',to=params.get('to')||'',queue=params.get('queue')||'';
    if(queue&&!['mine'].includes(queue))throw new HttpError(400,'Choose a valid approval queue.');
    if(status.some(state=>!['draft','submitted','manager_review','finance_review','changes_requested','approved','exported','archived'].includes(state)))throw new HttpError(400,'Choose a valid report status.');
    const scope=reportVisibility('$2','$3'),base=[member.company_id,member.id,member.role];
    const totals=(await c.query(`SELECT r.state,r.currency,count(DISTINCT r.id)::int AS count,COALESCE(sum(l.company_minor),0)::text AS total_minor,COALESCE(bool_or(l.id IS NOT NULL AND l.company_minor IS NULL),false) AS incomplete FROM expense_reports r LEFT JOIN expense_lines l ON l.company_id=r.company_id AND l.report_id=r.id AND l.removed_at IS NULL WHERE r.company_id=$1 AND ${scope} GROUP BY r.state,r.currency ORDER BY r.state,r.currency`,base)).rows;
    const filters:string[]=[];const values:unknown[]=[...base];
    const queueMine=waitingFor('$2','$3');
    if(queue==='mine')filters.push(queueMine);
    if(status.length){values.push(status);filters.push(`r.state=ANY($${values.length}::text[])`);}
    if(search){values.push(`%${search.replace(/[\\%_]/g,'\\$&')}%`);filters.push(`(r.title ILIKE $${values.length} ESCAPE '\\' OR EXISTS(SELECT 1 FROM expense_lines q WHERE q.company_id=r.company_id AND q.report_id=r.id AND q.removed_at IS NULL AND q.merchant ILIKE $${values.length} ESCAPE '\\') OR EXISTS(SELECT 1 FROM memberships om JOIN auth_user ou ON ou.id=om.user_id WHERE om.company_id=r.company_id AND om.id=r.owner_id AND ou.name ILIKE $${values.length} ESCAPE '\\'))`);}
    if(category){values.push(uuid(category));filters.push(`EXISTS(SELECT 1 FROM expense_lines q WHERE q.company_id=r.company_id AND q.report_id=r.id AND q.removed_at IS NULL AND q.category_id=$${values.length})`);}
    if(from||to){const start=from?date(from):null,end=to?date(to):null;values.push(start,end);filters.push(`EXISTS(SELECT 1 FROM expense_lines q WHERE q.company_id=r.company_id AND q.report_id=r.id AND q.removed_at IS NULL AND ($${values.length-1}::date IS NULL OR q.expense_date >= $${values.length-1}::date) AND ($${values.length}::date IS NULL OR q.expense_date <= $${values.length}::date))`);}
    const filterSql=filters.length?' AND '+filters.join(' AND '):'';const count=Number((await c.query(`SELECT count(*)::int AS count FROM expense_reports r WHERE r.company_id=$1 AND ${scope}${filterSql}`,values)).rows[0].count);
    values.push(size,page*size);const reports=(await c.query(`SELECT r.*,(SELECT ou.name FROM memberships om JOIN auth_user ou ON ou.id=om.user_id WHERE om.company_id=r.company_id AND om.id=r.owner_id) AS owner_name,COALESCE((SELECT sum(l.company_minor)::text FROM expense_lines l WHERE l.company_id=r.company_id AND l.report_id=r.id AND l.removed_at IS NULL),'0') AS total_minor FROM expense_reports r WHERE r.company_id=$1 AND ${scope}${filterSql} ORDER BY r.updated_at DESC,r.id LIMIT $${values.length-1} OFFSET $${values.length}`,[...values])).rows;
    const categories=(await c.query('SELECT id,name,threshold_minor FROM categories WHERE company_id=$1 AND active ORDER BY name',[a.company_id])).rows;
    const costCenters=(await c.query('SELECT id,name FROM cost_centers WHERE company_id=$1 AND active ORDER BY name',[a.company_id])).rows;
    const company=(await c.query('SELECT name,currency FROM companies WHERE id=$1',[a.company_id])).rows[0];
    const waitingForMeCount=Number((await c.query(`SELECT count(DISTINCT r.id)::int AS count FROM expense_reports r WHERE r.company_id=$1 AND ${scope} AND ${queueMine}`,base)).rows[0].count);
    return Response.json({reports,categories,costCenters,company,page,size,count,pages:Math.ceil(count/size),statusTotals:totals,waitingForMeCount});
  });
}
export async function mutateReport(request:Request){
  const initial=await claimActor(request),body=await jsonBody(request);
  return transaction(async c=>{
    const a=await companyLock(c,initial);
    await assertWritable(c,a.company_id);
    if(body.action==='create'){
      const id=randomUUID(),company=(await c.query('SELECT currency FROM companies WHERE id=$1',[a.company_id])).rows[0];
      await c.query('INSERT INTO expense_reports(id,company_id,owner_id,title,currency) VALUES($1,$2,$3,$4,$5)',[id,a.company_id,a.id,text(body.title,'Report title',160),company.currency]);
      await audit(c,a,'report.created',id);return Response.json({id},{status:201});
    }
    const report=await scopedReport(c,a,uuid(body.reportId),['title','line','remove_line','remove_receipt','apply_ocr'].includes(String(body.action)));
    await c.query('SELECT id FROM expense_reports WHERE company_id=$1 AND id=$2 FOR UPDATE',[a.company_id,report.id]);
    if(body.action==='comment'){
      const comment=text(body.body,'Comment',4000),commentId=randomUUID();
      const full=await c.query('SELECT 1 FROM report_comments WHERE company_id=$1 AND report_id=$2 LIMIT 1 OFFSET $3',
        [a.company_id,report.id,REPORT_COMMENT_LIMIT-1]);
      if(full.rowCount)throw new HttpError(409,'This report has reached its comment limit.');
      await c.query('INSERT INTO report_comments(id,company_id,report_id,author_id,body) VALUES($1,$2,$3,$4,$5)',[commentId,a.company_id,report.id,a.id,comment]);
      const recipientVisibility=reportVisibility('m.id','m.role');
      const pending=await pendingCommentNotices(c,a.company_id,String(report.id));
      const {fresh}=await commentNoticeCapacity(c,a.company_id);
      const recipients=(await c.query<{id:string;email:string}>(`
        SELECT id,email FROM (
          SELECT DISTINCT ON (lower(u.email)) m.id,u.email,(m.id=$2) AS is_owner
          FROM memberships m JOIN auth_user u ON u.id=m.user_id
          JOIN expense_reports r ON r.company_id=m.company_id AND r.id=$4
          WHERE m.company_id=$1 AND m.active AND m.id<>$3 AND (m.id=$2
            OR m.id IN (SELECT approver_id FROM report_approvals WHERE company_id=$1 AND report_id=$4 AND revision=$5 AND decision NOT IN ('reassigned','revoked'))
            OR m.id IN (SELECT author_id FROM report_comments WHERE company_id=$1 AND report_id=$4))
            AND ${recipientVisibility}
          ORDER BY lower(u.email),is_owner DESC,m.id
        ) recipients
        ORDER BY (lower(email)=ANY($6::text[])) DESC,is_owner DESC,id
        LIMIT $7
      `,[a.company_id,report.owner_id,a.id,report.id,report.revision,[...pending.keys()],pending.size+fresh])).rows;
      let remaining=fresh;
      for(const recipient of recipients){
        const existing=pending.get(recipient.email.toLowerCase());
        if(existing){
          if(existing.accepts_coverage) await c.query('INSERT INTO comment_notice_coverage(job_id,comment_id) VALUES($1,$2)',[existing.id,commentId]);
        }else if(remaining>0){
          await queueEmail({
            report:{id:String(report.id),recipientId:recipient.id},
            to:recipient.email, subject:`Comment on ${report.title} · Neander Expense Management`,
            text:`There is a new comment on the Neander Expense Management report “${report.title}”. Sign in to view it: ${appOrigin()}/claims?id=${encodeURIComponent(String(report.id))}`,
          },`report-comment:${commentId}:${recipient.email}`,c,a.company_id);
          remaining--;
        }
      }
      await audit(c,a,'report.comment.created',String(report.id));return Response.json({commentId},{status:201});
    }
    if(body.action==='edit_comment'||body.action==='remove_comment'){
      version(report,body.version);
      const commentId=uuid(body.commentId),comment=(await c.query('SELECT id,author_id,body,removed_at FROM report_comments WHERE company_id=$1 AND report_id=$2 AND id=$3 FOR UPDATE',[a.company_id,report.id,commentId])).rows[0];
      if(!comment)throw new HttpError(404,'Comment not found.');
      if(comment.author_id!==a.id&&a.role!=='admin')throw new HttpError(403,'Only the comment author or a company administrator can change this comment.');
      if(comment.removed_at)throw new HttpError(409,'Removed comments cannot be changed.');
      const action=body.action==='edit_comment'?'edited':'removed';
      // Edits share a report budget. A comment always retains its one audited removal.
      if(action==='edited'){
        const full=await c.query("SELECT 1 FROM report_comment_history WHERE company_id=$1 AND report_id=$2 AND action='edited' LIMIT 1 OFFSET $3",
          [a.company_id,report.id,REPORT_COMMENT_EDIT_LIMIT-1]);
        if(full.rowCount)throw new HttpError(409,'This report has reached its comment edit history limit.');
      }
      await c.query('INSERT INTO report_comment_history(id,company_id,report_id,comment_id,actor_id,action,body) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),a.company_id,report.id,commentId,a.id,action,comment.body]);
      if(action==='edited')await c.query('UPDATE report_comments SET body=$1 WHERE company_id=$2 AND report_id=$3 AND id=$4',[text(body.body,'Comment',4000),a.company_id,report.id,commentId]);
      else await c.query('UPDATE report_comments SET removed_at=now() WHERE company_id=$1 AND report_id=$2 AND id=$3',[a.company_id,report.id,commentId]);
      await bump(c,report.id);await audit(c,a,`report.comment.${action}`,commentId);return Response.json({saved:true});
    }
    // Taking away one named receipt is right whatever else changed in the draft, so a second window needs no reload first.
    if(body.action==='remove_receipt')return removeReceiptLocked(c,a,report,body);
    version(report,body.version);
    if(body.action==='submit')return submitLocked(c,a,report);
    if(body.action==='start_review')return startReviewLocked(c,a,report,body);
    if(body.action==='decide')return decideLocked(c,a,report,body);
    if(body.action==='withdraw')return withdrawLocked(c,a,report);
    if(body.action==='revise')return reviseLocked(c,a,report);
    if(body.action==='correct')return correctLocked(c,a,report);
    if(body.action==='archive'){
      if(!['admin','finance'].includes(a.role)||report.state!=='exported')throw new HttpError(403,'Only finance or an administrator can archive an exported report.');
      await c.query("UPDATE expense_reports SET state='archived',version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2",[a.company_id,report.id]);await audit(c,a,'report.archived',report.id);return Response.json({state:'archived'});
    }
    if(body.action==='restore'){
      if(!['admin','finance'].includes(a.role)||report.state!=='archived')throw new HttpError(403,'Only finance or an administrator can restore an archived report.');
      await c.query("UPDATE expense_reports SET state='exported',version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2",[a.company_id,report.id]);await audit(c,a,'report.restored',report.id);return Response.json({state:'exported'});
    }
    if(body.action==='dueDate'){
      if(!['admin','finance'].includes(a.role))throw new HttpError(403,'Only finance or an administrator can set a report due date.');
      const due=body.dueDate===null||body.dueDate===''?null:date(body.dueDate);
      await c.query('UPDATE expense_reports SET due_date=$1,version=version+1,updated_at=now() WHERE company_id=$2 AND id=$3',[due,a.company_id,report.id]);await audit(c,a,'report.due_date.updated',report.id);return Response.json({dueDate:due});
    }
    if(body.action==='ask_reason')return askReasonLocked(c,a,report);
    if(body.action==='delete')return deleteDraftLocked(c,a,report);
    if(body.action==='reassign')return reassignLocked(c,a,report,body);
    if(body.action==='override'){
      if(!['admin','manager','finance'].includes(a.role)||(report.owner_id===a.id&&!(await reviewRights(c,a,report)).alone))throw new HttpError(403,'A different authorized administrator, manager or finance reviewer must decide.');
      const view=await reportReview(c,a,report),item=view.exceptions.find(e=>e.lineId===body.lineId&&e.type===body.type&&e.evidence===body.evidence);
      if(!item||!item.overridable)throw new HttpError(409,'Exception evidence changed or cannot be overridden. Reload the report.');
      await c.query('INSERT INTO expense_exception_decisions(id,company_id,line_id,type,evidence,reason,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),a.company_id,item.lineId,item.type,item.evidence,text(body.reason,'Override reason',2000),a.id]);
      await audit(c,a,'exception.overridden',item.lineId);
      if(await settleReasonRequest(c,a,report)&&report.owner_id!==a.id)await tellReasonsGiven(c,a,report);
      // After the last reason a draft can be private to its owner again.
      const open=await c.query(`SELECT 1 FROM expense_reports r WHERE r.company_id=$1 AND r.id=$2 AND ${reportVisibility('$3::uuid','$4')}`,[a.company_id,report.id,a.id,a.role]);
      return Response.json({saved:true,returned:!open.rowCount});
    }
    if(body.action==='remove_line'){
      if(report.owner_id!==a.id||report.state!=='draft')throw new HttpError(403,'Only the owner can remove an expense from a draft.');
      const removed=await c.query('UPDATE expense_lines SET removed_at=now(),updated_at=now() WHERE company_id=$1 AND report_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id',[a.company_id,report.id,uuid(body.lineId)]);if(!removed.rowCount)throw new HttpError(404,'Line not found.');
    }else if(body.action==='apply_ocr'){
      if(report.owner_id!==a.id||report.state!=='draft')throw new HttpError(403,'Only the owner can apply OCR to a draft.');
      const id=uuid(body.lineId),receiptId=uuid(body.receiptId),fields=Array.isArray(body.fields)?body.fields:[];
      const line=(await c.query('SELECT * FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND id=$3 AND removed_at IS NULL FOR UPDATE',[a.company_id,report.id,id])).rows[0];if(!line)throw new HttpError(404,'Line not found.');
      const job=(await c.query('SELECT j.result FROM receipt_jobs j JOIN receipts r ON r.company_id=j.company_id AND r.id=j.receipt_id JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE j.company_id=$1 AND j.receipt_id=$2 AND l.report_id=$3 AND l.id=$4',[a.company_id,receiptId,report.id,id])).rows[0];if(!job)throw new HttpError(404,'Receipt not found.');
      const result=(job.result??{}) as Row,allowed=['merchant','date','amount','currency'],updated:Record<string,unknown>={};
      for(const field of fields){if(!allowed.includes(String(field)))throw new HttpError(400,'Choose a valid OCR field.');const suggestion=result[field] as Row|undefined,key=field==='date'?'expense_date':field==='amount'?'original_amount':field;const empty=field==='currency'?line.original_minor===null&&line.original_currency===report.currency:line[key]===null||line[key]==='';if(!suggestion||suggestion.state==='failed'||suggestion.value===null||suggestion.value===undefined||!empty)continue;
       const value=String(suggestion.value);if(field==='merchant')updated.merchant=text(value,'Merchant',160);else if(field==='date')updated.expense_date=date(value);else if(field==='amount'||field==='currency')updated[field]=value;
       await c.query('INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values,source,receipt_id,field,confidence,state) VALUES($1,$2,$3,$4,$5::jsonb,\'ocr\',$6,$7,$8,$9)',[randomUUID(),a.company_id,id,a.user_id,JSON.stringify({value}),receiptId,field,Number(suggestion.confidence)||0,String(suggestion.state)]);
      }
      const currencyChanged=updated.currency!==undefined&&updated.currency!==line.original_currency;
      if(updated.amount!==undefined){const currency=updated.currency??line.original_currency,m=money({currency,amount:updated.amount,rate:currencyChanged?undefined:line.rate,rateDate:currencyChanged?undefined:line.rate_date},report.currency);updated.original_minor=m.minor;updated.original_amount=m.originalAmount;updated.original_currency=m.currency;updated.original_exponent=m.originalExponent;updated.company_minor=m.companyMinor;updated.company_currency=report.currency;updated.company_exponent=m.companyExponent;updated.rate=m.rate;updated.rate_scaled=m.scaled;updated.rate_date=m.rateDate;delete updated.amount;delete updated.currency;}
      else if(updated.currency!==undefined){const currency=String(updated.currency),originalExponent=exponent(currency);updated.original_currency=currency;updated.original_exponent=originalExponent;updated.company_minor=null;updated.rate=currency===report.currency?'1':null;updated.rate_scaled=currency===report.currency?'1000000000000':null;updated.rate_date=null;delete updated.currency;}
      const keys=Object.keys(updated);if(keys.length){const map:Record<string,string>={merchant:'merchant',expense_date:'expense_date',original_minor:'original_minor',original_amount:'original_amount',original_currency:'original_currency',original_exponent:'original_exponent',company_minor:'company_minor',company_currency:'company_currency',company_exponent:'company_exponent',rate:'rate',rate_scaled:'rate_scaled',rate_date:'rate_date'};const assigns=keys.map((key,i)=>`${map[key]}=$${i+4}`).join(',');await c.query(`UPDATE expense_lines SET ${assigns},updated_at=now() WHERE company_id=$1 AND report_id=$2 AND id=$3`,[a.company_id,report.id,id,...keys.map(k=>updated[k])]);}
    }else if(body.action==='title')await c.query('UPDATE expense_reports SET title=$1 WHERE company_id=$2 AND id=$3',[text(body.title,'Report title',160),a.company_id,report.id]);
    else if(body.action==='line'){
      const id=body.lineId?uuid(body.lineId):randomUUID();
      if(body.lineId&&!(await c.query('SELECT id FROM expense_lines WHERE id=$1 AND company_id=$2 AND report_id=$3',[id,a.company_id,report.id])).rowCount)throw new HttpError(404,'Line not found.');
      if(!body.lineId&&(await c.query('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2',[a.company_id,report.id])).rowCount!>=100)throw new HttpError(400,'Use at most 100 lines per report.');
      const category=body.categoryId?uuid(body.categoryId):null,costCenter=body.costCenterId?uuid(body.costCenterId):null;
      for(const [table,value]of [['categories',category],['cost_centers',costCenter]])if(value&&!(await c.query(`SELECT id FROM ${table} WHERE company_id=$1 AND id=$2 AND active`,[a.company_id,value])).rowCount)throw new HttpError(404,'Active category or cost center not found in this company.');
      if(body.billable!==undefined&&typeof body.billable!=='boolean')throw new HttpError(400,'Billable must be true or false.');
      const existing=body.lineId?(await c.query('SELECT original_currency,rate,rate_date FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND id=$3',[a.company_id,report.id,id])).rows[0]:undefined;
      const currencyChanged=Boolean(existing)&&String(body.currency)!==existing.original_currency;
      if(currencyChanged&&existing.original_currency===report.currency&&existing.rate==='1'&&String(body.rate)==='1'&&body.rateConfirmed!==true&&body.rateConfirmed!=='true')throw new HttpError(400,'Enter an exchange rate for the changed currency.');
      const m=money(body,report.currency),merchant=optionalText(body.merchant,'Merchant',expenseEditTextLimits.merchant);
      const edit={
        merchant,expenseDate:date(body.expenseDate),categoryId:category,
        purpose:optionalText(body.purpose,'Business purpose',expenseEditTextLimits.purpose),
        billable:body.billable??false,costCenterId:costCenter,notes:expenseNotes(body.notes),
        amount:m.originalAmount,currency:m.currency,rate:m.rate,rateDate:m.rateDate,
      } satisfies Record<keyof typeof expenseEditTextLimits,string|null> & {billable:boolean};
      const values=[id,a.company_id,report.id,edit.merchant,normalizeMerchant(edit.merchant),edit.expenseDate,edit.categoryId,edit.purpose,edit.billable,edit.costCenterId,edit.notes,m.minor,edit.currency,m.originalExponent,m.companyMinor,report.currency,m.companyExponent,edit.rate,m.scaled,edit.rateDate,a.user_id,edit.amount];
      await c.query(`INSERT INTO expense_lines(id,company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,billable,cost_center_id,notes,original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,rate,rate_scaled,rate_date,entered_by,original_amount,edited_fields) VALUES(${values.map((_,i)=>'$'+(i+1)).join(',')},'{}') ON CONFLICT(id) DO UPDATE SET merchant=EXCLUDED.merchant,normalized_merchant=EXCLUDED.normalized_merchant,expense_date=EXCLUDED.expense_date,category_id=EXCLUDED.category_id,purpose=EXCLUDED.purpose,billable=EXCLUDED.billable,cost_center_id=EXCLUDED.cost_center_id,notes=EXCLUDED.notes,original_minor=EXCLUDED.original_minor,original_currency=EXCLUDED.original_currency,original_exponent=EXCLUDED.original_exponent,company_minor=EXCLUDED.company_minor,rate=EXCLUDED.rate,rate_scaled=EXCLUDED.rate_scaled,rate_date=EXCLUDED.rate_date,entered_by=EXCLUDED.entered_by,original_amount=EXCLUDED.original_amount,updated_at=now()`,values);
      const confirmed=JSON.stringify({merchant,expenseDate:edit.expenseDate,amount:body.amount??'',currency:edit.currency,actor:a.user_id,at:new Date().toISOString()});
      await c.query('UPDATE expense_lines SET edited_fields=$1 WHERE id=$2 AND company_id=$3',[confirmed,id,a.company_id]);
      await c.query('INSERT INTO expense_line_edits(id,company_id,line_id,actor_id,values) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.company_id,id,a.user_id,JSON.stringify(edit)]);
    }else throw new HttpError(400,'Unknown report action.');
    await settleReasonRequest(c,a,report);
    await bump(c,report.id);await audit(c,a,'report.'+body.action,report.id);return Response.json({saved:true});
  });
}

async function revisionSnapshot(c:PoolClient,a:Actor,report:Row,enforceBlocking=true){
 const view=await reportReview(c,a,report);
 const blocked=view.exceptions.filter(e=>e.severity==='block'&&!e.decision);
 if(enforceBlocking&&blocked.length)throw new HttpError(409,'Resolve or record reasons for blocking review flags before submission.');
 const policy=(await c.query('SELECT version,receipt_threshold_minor FROM company_policy WHERE company_id=$1',[a.company_id])).rows[0];
 const owner=(await c.query('SELECT m.id AS membership_id,u.name,u.email FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND m.id=$2',[a.company_id,report.owner_id])).rows[0];
 const lines=await Promise.all(view.lines.map(async l=>({ ...l,category_name:l.category_id?(await c.query('SELECT name FROM categories WHERE company_id=$1 AND id=$2',[a.company_id,l.category_id])).rows[0]?.name??null:null,cost_center_name:l.cost_center_id?(await c.query('SELECT name FROM cost_centers WHERE company_id=$1 AND id=$2',[a.company_id,l.cost_center_id])).rows[0]?.name??null:null })));
 return {report:{id:report.id,title:report.title,owner_id:report.owner_id,currency:report.currency},owner,lines,receipts:view.receipts.map(r=>({id:r.id,line_id:r.line_id,filename:r.filename,mime:r.mime,size:r.size,sha256:r.sha256})),policy,exceptions:view.exceptions.map(e=>({lineId:e.lineId,type:e.type,severity:e.severity,evidence:e.evidence,reason:e.decision?.reason??null}))};
}
async function freezeRevision(c:PoolClient,a:Actor,report:Row,revision:number,supersedes:string|null=null){
 const snapshot=await revisionSnapshot(c,a,report),serialized=JSON.stringify(snapshot),sha=createHash('sha256').update(stableJson(snapshot)).digest('hex'),id=randomUUID();
 await c.query('INSERT INTO report_revisions(id,company_id,report_id,revision,snapshot,sha256,created_by,supersedes_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)',[id,a.company_id,report.id,revision,serialized,sha,a.user_id,supersedes]);return {id,revision,snapshot,sha256:sha};
}
const reportLink=(id:unknown)=>`${appOrigin()}/claims?id=${encodeURIComponent(String(id))}`;
async function assignFinance(c:PoolClient,a:Actor,report:Row,revision:number){
 const [member]=await reviewersFor(c,a.company_id,String(report.id),'finance'),approvalId=randomUUID();
 await c.query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id) VALUES($1,$2,$3,$4,'finance',$5)",[approvalId,a.company_id,report.id,revision,member.id]);
 // Finance people get their own notice. Nobody is written to about what they just did.
 if(member.role!=='finance'&&member.id!==a.id)await queueApprovalNotice(c,a.company_id,{
  report:{id:String(report.id),recipientId:member.id,approvalId},
  to:member.email,subject:'A Neander Expense Management report is ready for finance review',
  text:`A Neander Expense Management report has been assigned to you for finance review. Sign in to review it: ${reportLink(report.id)}`,
 });
}
async function askReasonLocked(c:PoolClient,a:Actor,report:Row){
 if(report.owner_id!==a.id||report.state!=='draft')throw new HttpError(403,'Only the owner can ask for a review reason on a draft.');
 if((await reviewRights(c,a,report)).asked)throw new HttpError(409,'A reviewer has already been asked.');
 if(!await reasonsMissing(c,a,report))throw new HttpError(409,'This report does not need a review reason.');
 const [reviewer]=await reviewersFor(c,a.company_id,String(report.id),'manager');
 if(!reviewer||reviewer.id===a.id)throw new HttpError(409,'You are the only reviewer. Record the reason on the expense.');
 const requestId=randomUUID();
 await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$4,$5,$6,$7)',[requestId,a.company_id,report.id,report.revision,'reason_requested',a.user_id,reviewer.id]);
 await queueEmail({report:{id:String(report.id),recipientId:reviewer.id},to:reviewer.email,subject:'A report needs your reason · Neander Expense Management',
  text:`${a.name} cannot send the report “${report.title}” before a reviewer gives a reason. Sign in to look at it: ${reportLink(report.id)}`},`report-reason:${requestId}`,c,a.company_id);
 await bump(c,String(report.id));await audit(c,a,'report.reason.requested',String(report.id));return Response.json({asked:reviewer.name});
}
async function reasonsMissing(c:PoolClient,a:Actor,report:Row){
 return (await reportReview(c,a,report)).exceptions.some(item=>item.severity==='block'&&item.overridable&&!item.decision);
}
/** A request ends as soon as no reason is needed any more, so the draft is private again. Returns whether one ended. */
async function settleReasonRequest(c:PoolClient,a:Actor,report:Row){
 const open=(await c.query<{id:string}>(`SELECT asked.id FROM report_audit_links asked JOIN expense_reports r ON r.company_id=asked.company_id AND r.id=asked.report_id
  WHERE r.company_id=$1 AND r.id=$2 AND asked.action='reason_requested' AND asked.to_revision=r.revision AND ${openReasonRequest()}
   AND NOT EXISTS(SELECT 1 FROM report_audit_links closed WHERE closed.company_id=asked.company_id AND closed.report_id=asked.report_id AND closed.action='reason_settled' AND closed.detail=asked.id::text)`,[a.company_id,report.id])).rows;
 if(!open.length||await reasonsMissing(c,a,report))return false;
 for(const {id} of open)await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$4,$5,$6,$7)',[randomUUID(),a.company_id,report.id,report.revision,'reason_settled',a.user_id,id]);
 return true;
}
/** A changed limit can make open requests pointless. The company lock is held by the caller. */
export async function settleReasonRequests(c:PoolClient,a:Actor){
 const {rows}=await c.query(`SELECT r.* FROM expense_reports r WHERE r.company_id=$1 AND ${openReasonRequest()}`,[a.company_id]);
 for(const report of rows)await settleReasonRequest(c,a,report);
}
async function tellReasonsGiven(c:PoolClient,a:Actor,report:Row){
 const owner=(await c.query('SELECT u.email FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND m.id=$2 AND m.active',[a.company_id,report.owner_id])).rows[0];
 if(owner)await queueEmail({report:{id:String(report.id),recipientId:String(report.owner_id)},to:String(owner.email),subject:'You can send your report · Neander Expense Management',
  text:`${a.name} gave the reason that your report “${report.title}” needed. Sign in to submit it: ${reportLink(report.id)}`},`report-reason-given:${randomUUID()}`,c,a.company_id);
}
/** Takes a receipt off an expense. The file goes too, unless it is evidence: then it stays with a removed line, out of every list, check and total. */
async function removeReceiptLocked(c:PoolClient,a:Actor,report:Row,body:Row){
 const id=uuid(body.receiptId);
 const receipt=(await c.query<{line_id:string;filename:string;evidence:boolean}>(`SELECT r.line_id,r.filename,${receiptIsEvidence} AS evidence FROM receipts r
  JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id JOIN expense_reports report ON report.company_id=l.company_id AND report.id=l.report_id
  WHERE r.company_id=$1 AND report.id=$2 AND r.id=$3 AND l.removed_at IS NULL FOR UPDATE OF r`,[a.company_id,report.id,id])).rows[0];
 if(!receipt){
  // A second click, or another window, was first.
  if((await c.query("SELECT 1 FROM foundation_audit WHERE company_id=$1 AND actor_id=$2 AND action='receipt.removed' AND target=$3",[a.company_id,a.user_id,id])).rowCount)return Response.json({saved:true});
  throw new HttpError(404,'Receipt not found.');
 }
 if(receipt.evidence){
  const place=(await c.query("SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND removed_at IS NOT NULL AND edited_fields->>'removedReceipts'='true' LIMIT 1",[a.company_id,report.id])).rows[0]?.id
   ??(await c.query(`INSERT INTO expense_lines(id,company_id,report_id,original_currency,original_exponent,company_currency,company_exponent,entered_by,edited_fields,removed_at)
    SELECT $1,company_id,report_id,original_currency,original_exponent,company_currency,company_exponent,$2,'{"removedReceipts":true}',now() FROM expense_lines WHERE company_id=$3 AND id=$4 RETURNING id`,[randomUUID(),a.user_id,a.company_id,receipt.line_id])).rows[0].id;
  await c.query('UPDATE receipts SET line_id=$1 WHERE company_id=$2 AND id=$3',[place,a.company_id,id]);
 }else{
  // A reader that is still at work finds its job gone and saves nothing.
  await c.query('DELETE FROM receipt_jobs WHERE company_id=$1 AND receipt_id=$2',[a.company_id,id]);
  await c.query('DELETE FROM receipts WHERE company_id=$1 AND id=$2',[a.company_id,id]);
 }
 await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$4,$5,$6,$7)',[randomUUID(),a.company_id,report.id,report.revision,'receipt_removed',a.user_id,receipt.filename]);
 // The duplicate can be gone for another report as well.
 await settleReasonRequests(c,a);
 await bump(c,String(report.id));await audit(c,a,'receipt.removed',id);return Response.json({saved:true});
}
async function deleteDraftLocked(c:PoolClient,a:Actor,report:Row){
 if(report.owner_id!==a.id||report.state!=='draft')throw new HttpError(403,'Only the owner can delete a draft.');
 if(report.revision!==0)throw new HttpError(409,'This report was sent before, so its history is kept. It cannot be deleted.');
 const own=[a.company_id,report.id],lines='SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2';
 await c.query("UPDATE delivery_jobs SET status='cancelled',next_at='infinity',last_error='The draft was deleted before this notice was sent' WHERE company_id=$1 AND status IN ('pending','retry','not_configured','disabled','failed') AND (event_key IN (SELECT 'report-reason:'||id::text FROM report_audit_links WHERE company_id=$1 AND report_id=$2) OR split_part(event_key,':',2) IN (SELECT id::text FROM report_comments WHERE company_id=$1 AND report_id=$2))",own);
 for(const [table,where] of [
  ['receipt_jobs',`receipt_id IN (SELECT id FROM receipts WHERE company_id=$1 AND line_id IN (${lines}))`],['expense_line_edits',`line_id IN (${lines})`],
  ['expense_exception_decisions',`line_id IN (${lines})`],['receipts',`line_id IN (${lines})`],['expense_lines','report_id=$2'],
  ['report_comment_history','report_id=$2'],['report_comments','report_id=$2'],['report_due_reminders','report_id=$2'],['report_audit_links','report_id=$2'],
 ])await c.query(`DELETE FROM ${table} WHERE company_id=$1 AND ${where}`,own);
 await c.query('DELETE FROM expense_reports WHERE company_id=$1 AND id=$2',own);
 await audit(c,a,'report.deleted',String(report.id));return Response.json({deleted:true});
}
async function submitLocked(c:PoolClient,a:Actor,report:Row){
 if(report.owner_id!==a.id||!['draft','changes_requested'].includes(String(report.state)))throw new HttpError(409,'Only the report owner can submit a draft or requested correction.');
 const lineCount=Number((await c.query('SELECT count(*)::int AS count FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND removed_at IS NULL',[a.company_id,report.id])).rows[0].count);if(!lineCount)throw new HttpError(409,'Add at least one expense');
 const previous=(await c.query('SELECT id FROM report_revisions WHERE company_id=$1 AND report_id=$2 ORDER BY revision DESC LIMIT 1',[a.company_id,report.id])).rows[0];
 const revision=Number(report.revision)+1,[manager]=await reviewersFor(c,a.company_id,String(report.id),'manager'),frozen=await freezeRevision(c,a,report,revision,previous?.id??null),approvalId=randomUUID();
 await c.query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id) VALUES($1,$2,$3,$4,'manager',$5)",[approvalId,a.company_id,report.id,revision,manager.id]);
 if(manager.id!==a.id)await queueApprovalNotice(c,a.company_id,{
  report:{id:String(report.id),recipientId:manager.id,approvalId},
  to:manager.email,subject:'A Neander Expense Management report is ready for review',
  text:`A Neander Expense Management report has been assigned to you for manager review. Sign in to review it: ${reportLink(report.id)}`,
 });
 if(manager.rank>1){
  const why=manager.id===a.id?`Owner ${manager.id} reviews their own report because the company has no other reviewer`:manager.role==='admin'?`Fallback administrator ${manager.id} assigned because no eligible team manager was available`:`Fallback reviewer ${manager.id} assigned because no eligible team manager or administrator was available`;
  await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$4,$5,$6,$7)',[randomUUID(),a.company_id,report.id,revision,manager.id===a.id?'owner_approver':'fallback_approver',a.user_id,why]);await audit(c,a,'report.fallback_approver.assigned',String(report.id));
 }
 await c.query("UPDATE expense_reports SET revision=$1,state='submitted',version=version+1,updated_at=now() WHERE company_id=$2 AND id=$3",[revision,a.company_id,report.id]);
 await audit(c,a,'report.submitted',String(report.id));return Response.json({state:'submitted',revision,sha256:frozen.sha256});
}
async function startReviewLocked(c:PoolClient,a:Actor,report:Row,body:Row){
 if(report.state!=='submitted'||!(await reviewRights(c,a,report)).manager)throw new HttpError(403,'Only the assigned reviewer can start this review.');
 const revision=Number(body.revision);if(revision!==Number(report.revision))throw new HttpError(409,'Review is for a stale report revision.');
 const pending=(await c.query("SELECT id FROM report_approvals WHERE company_id=$1 AND report_id=$2 AND revision=$3 AND stage='manager' AND approver_id=$4 AND decision='pending' FOR UPDATE",[a.company_id,report.id,revision,a.id])).rows[0];if(!pending)throw new HttpError(403,'This report is assigned to another reviewer.');
 await c.query("UPDATE expense_reports SET state='manager_review',version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2",[a.company_id,report.id]);await audit(c,a,'report.manager_review.started',String(report.id));return Response.json({state:'manager_review',revision});
}
async function decideLocked(c:PoolClient,a:Actor,report:Row,body:Row){
 const revision=Number(body.revision);if(!Number.isSafeInteger(revision)||revision!==Number(report.revision))throw new HttpError(409,'Approval is for a stale report revision.');
 const stage=body.stage;if(!['manager','finance'].includes(String(stage)))throw new HttpError(400,'Choose a valid approval stage.');
 const state=stage==='manager'?'manager_review':'finance_review';if(report.state!==state)throw new HttpError(409,'Report is not waiting at this approval stage.');
 const row=(await c.query("SELECT * FROM report_approvals WHERE company_id=$1 AND report_id=$2 AND revision=$3 AND stage=$4 AND decision NOT IN ('reassigned','revoked') FOR UPDATE",[a.company_id,report.id,revision,stage])).rows[0];
 if(!row||(stage==='manager'&&row.approver_id!==a.id))throw new HttpError(403,'This approval is assigned to another reviewer.');
 if(row.decision==='pending'&&!(await reviewRights(c,a,report))[stage as 'manager'|'finance'])throw new HttpError(403,report.owner_id===a.id?'Somebody else in your company must approve this report. Pass it on to them.':'Another reviewer must decide this approval.');
 if(stage==='finance')row.approver_id=a.id;
 if(row.decision!=='pending')throw new HttpError(409,'This approval has already been decided.');
 const decision=body.decision;if(!['approved','changes_requested'].includes(String(decision)))throw new HttpError(400,'Choose approve or request changes.');
 const reason=decision==='changes_requested'?text(body.reason,'Reason',2000):report.owner_id===a.id?'Approved by the owner. The company had no other reviewer.':null;
 const changed=await c.query("UPDATE report_approvals SET decision=$1,reason=$2,decided_at=now() WHERE id=$3 AND decision='pending' RETURNING id",[decision,reason,row.id]);if(!changed.rowCount)throw new HttpError(409,'This approval was already decided.');
 const financePrefix=financeNoticePrefix(String(report.id),revision);
 await retireApprovalNotices(c,a.company_id,[row.id],stage==='finance'?financePrefix:undefined);
 let next:string;
 if(decision==='changes_requested')next='changes_requested';else if(stage==='manager'){next='finance_review';await assignFinance(c,a,report,revision);}else next='approved';
 if(stage==='finance')await c.query('UPDATE report_approvals SET approver_id=$1 WHERE id=$2',[a.id,row.id]);
 if(decision==='changes_requested'||next==='approved'){
  const ownerEmail=(await c.query('SELECT u.email FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND m.id=$2',[a.company_id,report.owner_id])).rows[0]?.email;
  if(ownerEmail&&report.owner_id!==a.id){const key=`decision:${report.id}:${revision}:${stage}`;await queueEmail({report:{id:String(report.id),recipientId:String(report.owner_id)},to:String(ownerEmail),subject:decision==='approved'?'Your Neander Expense Management report was approved':'Changes were requested on your Neander Expense Management report',text:decision==='approved'?`Your Neander Expense Management report has been approved. Sign in to view it: ${appOrigin()}/claims?id=${encodeURIComponent(String(report.id))}`:`Changes were requested on your Neander Expense Management report. Sign in to review the feedback: ${appOrigin()}/claims?id=${encodeURIComponent(String(report.id))}`},key,c,a.company_id);}
 }
 if(stage==='manager'&&decision==='approved'){
  // The company lock covers admission for the whole audience. Review stays available in the app.
  const slots=await remainingApprovalNoticeCapacity(c,a.company_id);
  if(slots>0){
   const finance=(await c.query(`
    SELECT m.id,u.email FROM memberships m JOIN auth_user u ON u.id=m.user_id
    WHERE m.company_id=$1 AND m.active AND m.role='finance' AND m.id<>$2 AND m.id<>$3
    ORDER BY m.id LIMIT $4`,[a.company_id,report.owner_id,row.approver_id,slots])).rows;
   for(const recipient of finance)await queueEmail({report:{id:String(report.id),recipientId:recipient.id,role:'finance'},to:String(recipient.email),subject:'A Neander Expense Management report is ready for finance review',text:`A Neander Expense Management report has completed manager review and is ready for finance review. Sign in to review it: ${appOrigin()}/claims?id=${encodeURIComponent(String(report.id))}`},financePrefix+recipient.id,c,a.company_id);
  }
 }
 await c.query('UPDATE expense_reports SET state=$1,version=version+1,updated_at=now() WHERE company_id=$2 AND id=$3',[next,a.company_id,report.id]);await audit(c,a,`report.${stage}.${decision}`,String(report.id));
 return Response.json({state:next,revision});
}
async function withdrawLocked(c:PoolClient,a:Actor,report:Row){
 if(report.owner_id!==a.id||!['submitted','manager_review','finance_review','changes_requested'].includes(String(report.state)))throw new HttpError(409,'Only the owner can withdraw a report awaiting review.');
 const from=Number(report.revision),to=from+1;
 const revoked=await c.query<{id:string}>("UPDATE report_approvals SET decision='revoked',reason='withdrawn by owner',decided_at=now() WHERE company_id=$1 AND report_id=$2 AND revision=$3 AND decision='pending' RETURNING id",[a.company_id,report.id,from]);
 await retireApprovalNotices(c,a.company_id,revoked.rows.map(({id})=>id),
  report.state==='finance_review'?financeNoticePrefix(String(report.id),from):undefined);
 await c.query("UPDATE expense_reports SET state='draft',revision=$1,version=version+1,updated_at=now() WHERE company_id=$2 AND id=$3",[to,a.company_id,report.id]);await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[randomUUID(),a.company_id,report.id,from,to,'withdraw',a.user_id,'Owner withdrew; next submission requires fresh approvals']);await audit(c,a,'report.withdrawn',String(report.id));return Response.json({state:'draft',revision:to});
}
async function reviseLocked(c:PoolClient,a:Actor,report:Row){
 if(report.owner_id!==a.id||report.state!=='changes_requested')throw new HttpError(409,'A report can return to draft only after changes are requested.');
 await c.query("UPDATE expense_reports SET state='draft',version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2",[a.company_id,report.id]);await audit(c,a,'report.revision.opened',String(report.id));return Response.json({state:'draft',revision:report.revision});
}
async function correctLocked(c:PoolClient,a:Actor,report:Row){
 if(!['admin','finance'].includes(a.role)||!['approved','exported'].includes(String(report.state)))throw new HttpError(403,'Only finance or an administrator can correct an approved or exported report.');
 const current=(await c.query('SELECT id FROM report_revisions WHERE company_id=$1 AND report_id=$2 AND revision=$3',[a.company_id,report.id,report.revision])).rows[0];if(!current)throw new HttpError(409,'The current frozen revision is missing.');
 const previous=await c.query("UPDATE report_approvals SET decision='revoked',reason='authorized correction',decided_at=now() WHERE company_id=$1 AND report_id=$2 AND revision=$3 AND decision='approved'",[a.company_id,report.id,report.revision]);
 const revision=Number(report.revision)+1,snapshot=await revisionSnapshot(c,a,report,false),serialized=JSON.stringify(snapshot),sha=createHash('sha256').update(stableJson(snapshot)).digest('hex');
 const supersedes=current.id;
 await c.query('INSERT INTO report_revisions(id,company_id,report_id,revision,snapshot,sha256,created_by,supersedes_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)',[randomUUID(),a.company_id,report.id,revision,serialized,sha,a.user_id,supersedes]);
 await c.query("UPDATE expense_reports SET revision=$1,state='draft',version=version+1,updated_at=now() WHERE company_id=$2 AND id=$3",[revision,a.company_id,report.id]);await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[randomUUID(),a.company_id,report.id,report.revision,revision,'correction',a.user_id,`Authorized correction; ${previous.rowCount} approval(s) revoked`]);await audit(c,a,'report.corrected',String(report.id));return Response.json({state:'draft',revision,supersedes});
}
async function reassignLocked(c:PoolClient,a:Actor,report:Row,body:Row){
 if(!['admin','finance'].includes(a.role))throw new HttpError(403,'Only finance or an administrator can pass on a review.');
 const approval=(await c.query('SELECT ap.*,m.active,m.user_id FROM report_approvals ap JOIN memberships m ON m.company_id=ap.company_id AND m.id=ap.approver_id WHERE ap.company_id=$1 AND ap.report_id=$2 AND ap.id=$3 AND ap.revision=$4 FOR UPDATE OF ap',[a.company_id,report.id,uuid(body.approvalId),report.revision])).rows[0];
 if(!approval||approval.decision!=='pending'||(approval.active&&a.role!=='admin'))throw new HttpError(409,'This review can no longer be passed on. Reload the report.');
 const replacement=uuid(body.approverId),member=(await reviewersFor(c,a.company_id,String(report.id),approval.stage)).find(reviewer=>reviewer.id===replacement);
 if(!member||member.id===approval.approver_id)throw new HttpError(400,'Choose another active reviewer for this step.');
 await c.query('INSERT INTO report_audit_links(id,company_id,report_id,from_revision,to_revision,action,actor_id,detail) VALUES($1,$2,$3,$4,$4,$5,$6,$7)',[randomUUID(),a.company_id,report.id,approval.revision,'approver_reassigned',a.user_id,`${approval.active?'Approver':'Inactive approver'} ${approval.approver_id} reassigned to ${member.id} for ${approval.stage} review`]);
 await c.query("UPDATE report_approvals SET decision='reassigned',reason=$2,decided_at=now() WHERE id=$1 AND decision='pending'",[approval.id,approval.active?'passed on by an administrator':'inactive approver reassigned']);
 await retireApprovalNotices(c,a.company_id,[approval.id]);
 const newApprovalId=randomUUID();
 await c.query("INSERT INTO report_approvals(id,company_id,report_id,revision,stage,approver_id) VALUES($1,$2,$3,$4,$5,$6)",[newApprovalId,a.company_id,report.id,approval.revision,approval.stage,replacement]);
 if(member.id!==a.id)await queueApprovalNotice(c,a.company_id,{
  report:{id:String(report.id),recipientId:member.id,approvalId:newApprovalId},
  to:member.email,subject:'A Neander Expense Management report is ready for review',
  text:`A Neander Expense Management report has been reassigned to you for ${approval.stage} review. Sign in to review it: ${appOrigin()}/claims?id=${encodeURIComponent(String(report.id))}`,
 });
 await c.query('UPDATE expense_reports SET version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2',[a.company_id,report.id]);
 await audit(c,a,'report.approver.reassigned',approval.id);
 return Response.json({reassigned:true});
}
async function receiptAllowance(c:PoolClient,a:Actor,lineId:string) {
  const { rows: [usage] } = await c.query(`
    SELECT count(*) AS company_count, coalesce(sum(size), 0) AS company_bytes,
           count(*) FILTER (WHERE line_id = $2) AS line_count,
           coalesce(sum(size) FILTER (WHERE line_id = $2), 0) AS line_bytes,
           count(*) FILTER (WHERE uploaded_by = $3) AS member_count,
           coalesce(sum(size) FILTER (WHERE uploaded_by = $3), 0) AS member_bytes
    FROM receipts WHERE company_id = $1
  `, [a.company_id, lineId, a.user_id]);
  const capacity=receiptCapacityMultiplier();
  return [
    [Number(usage.line_count) >= RECEIPT_LINE_COUNT_LIMIT ? 0 : RECEIPT_LINE_BYTE_LIMIT - Number(usage.line_bytes),
      'This expense has reached its receipt storage limit.'],
    [Number(usage.company_count) >= RECEIPT_COMPANY_COUNT_LIMIT*capacity ? 0 : RECEIPT_COMPANY_BYTE_LIMIT*capacity - Number(usage.company_bytes),
      'This company has reached its receipt storage limit.'],
    [Number(usage.member_count) >= RECEIPT_MEMBER_COUNT_LIMIT*capacity ? 0 : RECEIPT_MEMBER_BYTE_LIMIT*capacity - Number(usage.member_bytes),
      'You have reached your receipt storage limit.'],
  ] as const;
}
function assertReceiptAllowance(allowance:Awaited<ReturnType<typeof receiptAllowance>>,size:number) {
  for (const [available,message] of allowance) {
    if (size > available) throw new HttpError(413,message);
  }
}
export async function uploadReceipt(request:Request,reportId:string){
  const initial=await claimActor(request),lineId=uuid(new URL(request.url).searchParams.get('lineId'));
  const id=uuid(reportId),expected=Number(request.headers.get('x-claim-version'));
  const allowance=await transaction(async c=>{
    const a=await current(c,initial);await assertWritable(c,a.company_id);
    const report=await scopedReport(c,a,id,true);
    if(!(await c.query('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND id=$3 AND removed_at IS NULL',[a.company_id,id,lineId])).rowCount)throw new HttpError(404,'Line not found.');
    version(report,expected);
    return receiptAllowance(c,a,lineId);
  });
  assertReceiptAllowance(allowance,1);
  let filename:string;try{filename=decodeURIComponent(request.headers.get('x-claim-filename')??'');}catch{throw new HttpError(400,'Invalid filename.');}
  filename=text(filename,'Filename',200).replace(/[\r\n/\\]/g,'_');
  const locale=request.headers.get('x-claim-locale')??'en-GB';if(!['en-GB','en-US','it-IT','de-DE'].includes(locale))throw new HttpError(400,'Choose a supported receipt date locale.');
  return withReceiptUpload(async ()=>{
    const mime=request.headers.get('content-type')??'',bytes=await receiptBody(request);
    assertReceiptAllowance(allowance,bytes.length);
    const file=await inspectReceipt(bytes,mime,filename);
    return transaction(async c=>{
      // Read usage after acquiring the company lock, including uploads that committed while we waited.
      await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      const a=await companyLock(c,initial);await assertWritable(c,a.company_id);const report=await scopedReport(c,a,id,true);
      version(report,expected);
      if(!(await c.query('SELECT id FROM expense_lines WHERE company_id=$1 AND report_id=$2 AND id=$3 AND removed_at IS NULL FOR UPDATE',[a.company_id,id,lineId])).rowCount)throw new HttpError(404,'Line not found.');
      assertReceiptAllowance(await receiptAllowance(c,a,lineId),file.size);
      const receiptId=randomUUID();
      await c.query('INSERT INTO receipts(id,company_id,line_id,filename,mime,size,sha256,original,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[receiptId,a.company_id,lineId,filename,mime,file.size,file.sha256,bytes,a.user_id]);
      await c.query('INSERT INTO receipt_jobs(id,company_id,receipt_id,locale) VALUES($1,$2,$3,$4)',[randomUUID(),a.company_id,receiptId,locale]);
      await settleReasonRequest(c,a,report);
      await bump(c,id);await audit(c,a,'receipt.uploaded',receiptId);return Response.json({id:receiptId,status:'queued',sha256:file.sha256},{status:201});
    });
  });
}
export async function accessReceipt(request:Request,id:string,retry=false){
  const initial=await claimActor(request);if(retry)await jsonBody(request);
  return transaction(async c=>{
    const a=retry?await companyLock(c,initial):await current(c,initial);if(retry)await assertWritable(c,a.company_id);
    const row=(await c.query('SELECT r.*,l.report_id FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id WHERE r.company_id=$1 AND r.id=$2 AND ($3::boolean OR l.removed_at IS NULL)',[a.company_id,uuid(id),retry])).rows[0];
    if(!row)throw new HttpError(404,'Receipt not found.');await scopedReport(c,a,row.report_id,retry);
    if(retry){const immediate=new URL(request.url).searchParams.get('run')==='now';const changed=await c.query("UPDATE receipt_jobs SET status='queued',next_at=now()+make_interval(secs=>$3),last_error=NULL WHERE receipt_id=$1 AND company_id=$2 AND status IN ('failed','uncertain') AND attempts<3 RETURNING id",[id,a.company_id,immediate?70:0]);if(!changed.rowCount)throw new HttpError(409,'Only failed or uncertain OCR below three attempts can retry. Manual entry is always available.');return Response.json({queued:true});}
    return new Response(row.original,{headers:{'Content-Type':row.mime,'Content-Length':String(row.size),'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Cache-Control':'private, no-store'}});
  });
}
