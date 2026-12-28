import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './transaction';
import { actor, expenseNotes, HttpError, jsonBody, text, uuid, type Actor } from './http';
import { parseCsv } from '../lib/csv';
import { amountMinor, calendarDate, convertExpense, exponent, normalizeMerchant, rateScaled } from '../lib/expense-money';
import { queueEmail } from './email';
import { appOrigin } from './config';
import { assertWritable } from './company-writable';
import { assertInvitationCapacity } from './invitation-budget';

type ImportType='employees'|'categories'|'expenses';
type Parsed={row:number;values:Record<string,string>;errors:string[];duplicates:string[]};
export const importPreviewQuota={count:50,bytes:8*1024*1024};
const digest=(v:string)=>createHash('sha256').update(v).digest('hex');
const columns:Record<ImportType,string[]>={employees:['email','role','team_id'],categories:['name','threshold_minor'],expenses:['report_id','merchant','expense_date','category_id','purpose','amount','currency','rate','rate_date','billable','cost_center_id','notes']};
function parse(type:ImportType,csv:string){
  let records:string[][];try{records=parseCsv(csv.replace(/^\uFEFF/,''));}catch(e){throw new HttpError(400,(e as Error).message);}
  if(!records.length)throw new HttpError(400,'CSV needs a header row.');
  const header=records[0].map(v=>v.trim().toLowerCase());if(header.length!==columns[type].length||header.some((v,i)=>v!==columns[type][i]))throw new HttpError(400,`CSV columns must be: ${columns[type].join(', ')}.`);
  return records.slice(1).filter(r=>r.some(v=>v.trim())).map((cells,i)=>({row:i+2,values:Object.fromEntries(header.map((h,j)=>[h,(cells[j]??'').trim()])),errors:cells.length===header.length?[]:[`Expected ${header.length} columns but found ${cells.length}.`],duplicates:[]} as Parsed));
}
function importIds(rows:Parsed[],column:string){
  const ids=new Set<string>();
  for(const {values} of rows){
    if(!values[column])continue;
    try{ids.add(uuid(values[column]).toLowerCase());}catch{/* Report invalid IDs during row validation. */}
  }
  return [...ids];
}

function importEmail(value:string){
  const email=text(value,'Email',254).toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.includes('\0'))throw new Error('Enter a valid email.');
  return email;
}

async function inspect(c:PoolClient,a:Actor,type:ImportType,parsed:Parsed[],mode:'preview'|'preflight'|'apply'){
  const rows=parsed.map(row=>({...row,values:{...row.values},errors:[...row.errors],duplicates:[] as string[]}));
  const seen=new Set<string>();
  const reports=new Map<string,string>();
  if(type==='employees'){
    const emailsByRow=new Map<Parsed,string>();
    for(const row of rows){
      try{emailsByRow.set(row,importEmail(row.values.email));}
      catch(e){row.errors.push((e as Error).message);}
    }
    const emails=[...new Set(emailsByRow.values())];
    const existing=new Set((await c.query<{email:string}>(`
      SELECT lower(u.email) AS email FROM memberships m JOIN auth_user u ON u.id=m.user_id
      WHERE m.company_id=$1 AND lower(u.email)=ANY($2::text[])
      UNION
      SELECT lower(email) FROM invitations WHERE company_id=$1 AND lower(email)=ANY($2::text[])
        AND accepted_at IS NULL AND revoked_at IS NULL`,[a.company_id,emails])).rows.map(row=>row.email));
    const teams=new Set((await c.query<{id:string}>('SELECT id FROM teams WHERE company_id=$1 AND id=ANY($2::uuid[]) AND active',
      [a.company_id,importIds(rows,'team_id')])).rows.map(row=>row.id));
    for(const [row,email] of emailsByRow){
      const v=row.values;
      try{
        if(!['employee','manager','finance','admin'].includes(v.role))throw new Error('Choose a valid role.');
        if(seen.has(email))row.errors.push('Repeated email in this file.');
        seen.add(email);
        if(existing.has(email))row.errors.push('This email already has a member or open invitation.');
        if(v.team_id&&!teams.has(uuid(v.team_id).toLowerCase()))throw new Error('Team is not active in this company.');
      }catch(e){row.errors.push((e as Error).message);}
    }
  }else if(type==='categories'){
    const names=[...new Set(rows.map(({values})=>values.name).filter(name=>name&&name.length<=120&&!name.includes('\0')))];
    const existing=new Set((await c.query<{name:string}>(`
      SELECT input.name FROM unnest($2::text[]) AS input(name)
      WHERE EXISTS (SELECT 1 FROM categories c WHERE c.company_id=$1 AND lower(c.name)=lower(input.name))`,
      [a.company_id,names])).rows.map(row=>row.name));
    for(const row of rows){
      try{
        const name=text(row.values.name,'Category name',120),key=name.toLocaleLowerCase();
        if(name.includes('\0'))throw new Error('Enter a valid category name.');
        if(seen.has(key))row.errors.push('Repeated category in this file.');
        seen.add(key);
        if(existing.has(name))row.errors.push('Category already exists in this company.');
        if(row.values.threshold_minor&&!/^\d{1,15}$/.test(row.values.threshold_minor))throw new Error('Threshold must be a nonnegative integer in minor units.');
      }catch(e){row.errors.push((e as Error).message);}
    }
  }else{
    const owned=await c.query<{id:string;currency:string}>(`
      SELECT id,currency FROM expense_reports
      WHERE company_id=$1 AND id=ANY($2::uuid[]) AND owner_id=$3 AND state='draft'
      ${mode==='apply'?'ORDER BY id FOR UPDATE':''}`,[a.company_id,importIds(rows,'report_id'),a.id]);
    for(const report of owned.rows)reports.set(report.id,report.currency);
    const counts=await c.query<{report_id:string;n:number}>(`
      SELECT report_id,count(*)::int AS n FROM expense_lines
      WHERE company_id=$1 AND report_id=ANY($2::uuid[]) GROUP BY report_id`,[a.company_id,[...reports.keys()]]);
    const reportCounts=new Map(counts.rows.map(row=>[row.report_id,row.n]));
    const categories=new Set((await c.query<{id:string}>('SELECT id FROM categories WHERE company_id=$1 AND id=ANY($2::uuid[]) AND active',
      [a.company_id,importIds(rows,'category_id')])).rows.map(row=>row.id));
    const centers=new Set((await c.query<{id:string}>('SELECT id FROM cost_centers WHERE company_id=$1 AND id=ANY($2::uuid[]) AND active',
      [a.company_id,importIds(rows,'cost_center_id')])).rows.map(row=>row.id));
    const duplicateCandidates:{row:Parsed;merchant:string;date:string|null;minor:string}[]=[];
    for(const row of rows){
      const v=row.values;
      try{
        const reportId=uuid(v.report_id).toLowerCase(),reportCurrency=reports.get(reportId);
        if(!reportCurrency)throw new Error('Report must be your editable draft in this company.');
        v.notes=expenseNotes(v.notes);
        const merchant=text(v.merchant,'Merchant',160),date=calendarDate(v.expense_date);
        text(v.purpose,'Business purpose',2000);
        const currency=v.currency||reportCurrency,minor=amountMinor(text(v.amount,'Amount',40),currency);
        const rate=currency===reportCurrency?'1':text(v.rate,'Rate',40);
        rateScaled(rate);
        if(currency!==reportCurrency&&!calendarDate(v.rate_date))throw new Error('Foreign currency requires a rate date.');
        if(!['true','false','yes','no','1','0',''].includes(v.billable.toLowerCase()))throw new Error('Billable must be true or false.');
        if(v.category_id&&!categories.has(uuid(v.category_id).toLowerCase()))throw new Error('Category is not active in this company.');
        if(v.cost_center_id&&!centers.has(uuid(v.cost_center_id).toLowerCase()))throw new Error('Cost center is not active in this company.');
        const companyMinor=convertExpense(minor,rate,currency,reportCurrency).toString(),normalized=normalizeMerchant(merchant);
        if(mode==='preview'){
          const lineKey=JSON.stringify([reportId,normalized,date,companyMinor]);
          if(seen.has(lineKey))row.duplicates.push('Possible duplicate in this file: same report, merchant, date and converted amount.');
          seen.add(lineKey);
        }
        const count=(reportCounts.get(reportId)??0)+1;
        reportCounts.set(reportId,count);
        if(count>100)throw new Error('A report can contain at most 100 expense lines.');
        if(mode==='preview')duplicateCandidates.push({row,merchant:normalized,date,minor:companyMinor});
      }catch(e){row.errors.push((e as Error).message);}
    }
    if(duplicateCandidates.length){
      const matches=await c.query<{row_number:number}>(`
        SELECT input.row_number FROM unnest($3::int[],$4::text[],$5::date[],$6::bigint[])
          AS input(row_number,merchant,expense_date,minor)
        WHERE EXISTS (
          SELECT 1 FROM expense_lines l JOIN expense_reports r ON r.company_id=l.company_id AND r.id=l.report_id
          WHERE l.company_id=$1 AND r.owner_id=$2 AND l.id<>'00000000-0000-0000-0000-000000000000'
            AND l.normalized_merchant=input.merchant AND l.expense_date=input.expense_date
            AND l.company_minor=input.minor AND l.removed_at IS NULL
        )`,[a.company_id,a.id,duplicateCandidates.map(x=>x.row.row),duplicateCandidates.map(x=>x.merchant),
        duplicateCandidates.map(x=>x.date),duplicateCandidates.map(x=>x.minor)]);
      const matchingRows=new Set(matches.rows.map(x=>x.row_number));
      for(const {row} of duplicateCandidates){
        if(matchingRows.has(row.row))row.duplicates.push('Possible duplicate: same employee, merchant, date and converted amount. Review; no row will be removed.');
      }
    }
  }
  return {rows,reports};
}

type Batch={id:string;created_by:string;sha256:string;import_type:ImportType;status:string;result:unknown};
async function lockImport(c:PoolClient,a:Actor,type:ImportType,key:string,fileHash:string){
  await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[a.company_id]);
  await assertWritable(c,a.company_id);
  const active=(await c.query('SELECT role FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND active FOR SHARE',[a.id,a.company_id,a.user_id])).rows[0];
  if(!active)throw new HttpError(403,'Company access is no longer active.');
  if(type!=='expenses'&&active.role!=='admin')throw new HttpError(403,'Only administrators can import employees or categories.');
  await c.query(`DELETE FROM csv_import_batches WHERE company_id=$1 AND status='previewed'
    AND created_at<=statement_timestamp()-interval '24 hours'`,[a.company_id]);
  const {rows:[old]}=await c.query<Batch>(`SELECT id,created_by,sha256,import_type,status,CASE WHEN status='applied' THEN result END AS result
    FROM csv_import_batches WHERE company_id=$1 AND idempotency_key=$2 FOR UPDATE`,[a.company_id,key]);
  if(old){
    if(old.created_by!==a.id)throw new HttpError(409,'Import key belongs to another user.');
    if(old.sha256!==fileHash||old.import_type!==type)throw new HttpError(409,'This idempotency key was already used for different import contents.');
  }
  return old;
}

function replay(old:Batch){
  return Response.json({batchId:old.id,applied:true,result:old.result,replayed:true});
}

async function previewQuotaExceeded(c:PoolClient,companyId:string,batchId:string,csv:string,payload:string|null){
  // Exclude the replaced row. Admission uses the CSV size as a lower bound;
  // saving also accounts for the exact stored JSON representation.
  const {rows:[usage]}=await c.query<{count:number;bytes:string}>(`
    SELECT count(*)::int AS count,
      COALESCE(sum(octet_length(csv)::bigint+COALESCE(octet_length(result::text),0)),0)
        + octet_length($3::text) + COALESCE(octet_length(($4::jsonb)::text),0) AS bytes
    FROM csv_import_batches WHERE company_id=$1 AND status='previewed' AND id<>$2`,
    [companyId,batchId,csv,payload]);
  return usage.count>=importPreviewQuota.count||Number(usage.bytes)>importPreviewQuota.bytes;
}

function previewLimit(){
  return Response.json({error:'This company has reached its saved CSV preview limit. Apply a valid preview or wait for previews to expire.'},{status:429});
}

export async function handleImport(request:Request){
  const a=await actor(request,['admin','finance','employee','manager']),body=await jsonBody(request,2_200_000),type=body.type as ImportType;
  if(!['employees','categories','expenses'].includes(type))throw new HttpError(400,'Choose employees, categories or expenses.');
  if(type==='employees'||type==='categories'){if(a.role!=='admin')throw new HttpError(403,'Only administrators can import employees or categories.');}
  const csv=text(body.csv,'CSV contents',1_048_576),key=text(request.headers.get('idempotency-key'),'Idempotency-Key',120),fileHash=digest(csv);
  const applying=body.action==='apply',newBatchId=randomUUID();
  const admission=await transaction(async c=>{
    const old=await lockImport(c,a,type,key,fileHash);
    if(old?.status==='applied')return replay(old);
    if(!applying&&await previewQuotaExceeded(c,a.company_id,old?.id??newBatchId,csv,null))return previewLimit();
  });
  if(admission)return admission;

  const parsed=parse(type,csv);
  if(parsed.length>1000)throw new HttpError(400,'Import at most 1000 rows.');
  // Validation can use a pool connection without blocking ordinary company writes.
  const inspected=await transaction(c=>inspect(c,a,type,parsed,applying?'preflight':'preview'));
  if(!applying){
    const errorCount=inspected.rows.filter(row=>row.errors.length).length;
    const preview={rows:inspected.rows,valid:inspected.rows.length-errorCount,errorCount};
    const payload=JSON.stringify(preview);
    return transaction(async c=>{
      const old=await lockImport(c,a,type,key,fileHash);
      if(old?.status==='applied')return replay(old);
      const batchId=old?.id??newBatchId;
      if(await previewQuotaExceeded(c,a.company_id,batchId,csv,payload))return previewLimit();
      await c.query(`INSERT INTO csv_import_batches(id,company_id,created_by,import_type,idempotency_key,sha256,csv,result)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT(id) DO UPDATE SET result=EXCLUDED.result`,
        [batchId,a.company_id,a.id,type,key,fileHash,csv,payload]);
      return Response.json({batchId,...preview});
    });
  }

  return transaction(async c=>{
    const old=await lockImport(c,a,type,key,fileHash);
    if(old?.status==='applied')return replay(old);
    if(inspected.rows.some(row=>row.errors.length))throw new HttpError(409,'Fix the row errors before applying this CSV import.');
    // Preview data is advisory. Validate mutable state again in the write transaction.
    const {rows,reports}=await inspect(c,a,type,parsed,'apply');
    if(rows.some(row=>row.errors.length))throw new HttpError(409,'Fix the row errors before applying this CSV import.');
    const batchId=old?.id??newBatchId;
    if(type==='employees')await assertInvitationCapacity(c,a.company_id,rows.length);
    const applied:string[]=[];
    for(const r of rows){const v=r.values;
      if(type==='categories'){const id=randomUUID();await c.query('INSERT INTO categories(id,company_id,name,threshold_minor) VALUES($1,$2,$3,$4)',[id,a.company_id,v.name.trim(),v.threshold_minor||null]);applied.push(id);}
      else if(type==='employees'){
        const email=v.email.trim().toLowerCase(),inviteId=randomUUID(),token=randomBytes(32).toString('hex');await c.query('UPDATE invitations SET revoked_at=now() WHERE company_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL',[a.company_id,email]);
        await c.query('INSERT INTO invitations(id,company_id,email,role,team_id,token_hash,invited_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval \'7 days\')',[inviteId,a.company_id,email,v.role,v.team_id||null,digest(token),a.id]);
        if(v.team_id)await c.query('UPDATE invitations SET team_id=$2 WHERE company_id=$1 AND id=$3',[a.company_id,uuid(v.team_id),inviteId]);
        await queueEmail({to:email,subject:'Your invitation · Neander Expense Management',text:`You have been invited to Neander Expense Management. Verify your email, then accept this invitation: ${appOrigin()}/invitation?token=${token}`},`invitation:${inviteId}`,c,a.company_id);applied.push(inviteId);
      }else{
        const reportId=uuid(v.report_id).toLowerCase(),reportCurrency=reports.get(reportId);
        if(!reportCurrency)throw new HttpError(409,'An imported report changed after preview. No rows were applied.');
        const currency=v.currency||reportCurrency,minor=amountMinor(v.amount,currency),rate=currency===reportCurrency?'1':v.rate,rateDate=currency===reportCurrency?null:calendarDate(v.rate_date),companyMinor=convertExpense(minor,rate,currency,reportCurrency),id=randomUUID();
        await c.query('INSERT INTO expense_lines(id,company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,billable,cost_center_id,notes,original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,rate,rate_scaled,rate_date,entered_by,original_amount) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)',[id,a.company_id,reportId,v.merchant,normalizeMerchant(v.merchant),calendarDate(v.expense_date),v.category_id?uuid(v.category_id):null,v.purpose,['true','yes','1'].includes(v.billable.toLowerCase()),v.cost_center_id?uuid(v.cost_center_id):null,v.notes,minor.toString(),currency,exponent(currency),companyMinor.toString(),reportCurrency,exponent(reportCurrency),rate,rateScaled(rate).toString(),rateDate,a.user_id,v.amount]);
        applied.push(id);
      }
    }
    if(reports.size)await c.query('UPDATE expense_reports SET version=version+1,updated_at=now() WHERE company_id=$1 AND id=ANY($2::uuid[])',[a.company_id,[...reports.keys()]]);
    const result={batchId,appliedCount:applied.length,ids:applied};
    await c.query(`INSERT INTO csv_import_batches(id,company_id,created_by,import_type,idempotency_key,sha256,csv,status,result,applied_at)
      VALUES($1,$2,$3,$4,$5,$6,'','applied',$7::jsonb,now())
      ON CONFLICT(id) DO UPDATE SET csv='',status='applied',result=EXCLUDED.result,applied_at=EXCLUDED.applied_at`,
      [batchId,a.company_id,a.id,type,key,fileHash,JSON.stringify(result)]);
    return Response.json({...result,applied:true});
  });
}
