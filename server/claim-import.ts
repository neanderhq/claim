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
async function inspect(c:PoolClient,a:Actor,type:ImportType,csv:string){
  const rows=parse(type,csv);if(rows.length>1000)throw new HttpError(400,'Import at most 1000 rows.');
  const seen=new Set<string>(),expenseSeen=new Set<string>(),reportAdds=new Map<string,number>();
  for(const r of rows){const v=r.values;
    try{
      if(type==='employees'){
        const email=text(v.email,'Email',254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('Enter a valid email.');
        if(!['employee','manager','finance','admin'].includes(v.role))throw new Error('Choose a valid role.');
        const key=email;if(seen.has(key))r.errors.push('Repeated email in this file.');seen.add(key);
        if((await c.query('SELECT 1 FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND lower(u.email)=$2',[a.company_id,email])).rowCount||(await c.query('SELECT 1 FROM invitations WHERE company_id=$1 AND lower(email)=$2 AND accepted_at IS NULL AND revoked_at IS NULL',[a.company_id,email])).rowCount)r.errors.push('This email already has a member or open invitation.');
        if(v.team_id&&!(await c.query('SELECT 1 FROM teams WHERE company_id=$1 AND id=$2 AND active',[a.company_id,uuid(v.team_id)])).rowCount)throw new Error('Team is not active in this company.');
      }else if(type==='categories'){
        const name=text(v.name,'Category name',120),key=name.toLocaleLowerCase();if(seen.has(key))r.errors.push('Repeated category in this file.');seen.add(key);
        if((await c.query('SELECT 1 FROM categories WHERE company_id=$1 AND lower(name)=lower($2)',[a.company_id,name])).rowCount)r.errors.push('Category already exists in this company.');
        if(v.threshold_minor&&!/^\d{1,15}$/.test(v.threshold_minor))throw new Error('Threshold must be a nonnegative integer in minor units.');
      }else{
        const reportId=uuid(v.report_id),report=(await c.query("SELECT r.*,c.currency AS company_currency FROM expense_reports r JOIN companies c ON c.id=r.company_id WHERE r.company_id=$1 AND r.id=$2 AND r.owner_id=$3 AND r.state='draft'",[a.company_id,reportId,a.id])).rows[0];if(!report)throw new Error('Report must be your editable draft in this company.');
        v.notes=expenseNotes(v.notes);
        const merchant=text(v.merchant,'Merchant',160),date=calendarDate(v.expense_date);text(v.purpose,'Business purpose',2000);const currency=v.currency||String(report.currency),minor=amountMinor(text(v.amount,'Amount',40),currency),rate=currency===report.currency?'1':text(v.rate,'Rate',40);rateScaled(rate);const rateDate=currency===report.currency?null:calendarDate(v.rate_date);if(currency!==report.currency&&!rateDate)throw new Error('Foreign currency requires a rate date.');
        if(!['true','false','yes','no','1','0',''].includes(v.billable.toLowerCase()))throw new Error('Billable must be true or false.');
        if(v.category_id&&!(await c.query('SELECT 1 FROM categories WHERE company_id=$1 AND id=$2 AND active',[a.company_id,uuid(v.category_id)])).rowCount)throw new Error('Category is not active in this company.');
        if(v.cost_center_id&&!(await c.query('SELECT 1 FROM cost_centers WHERE company_id=$1 AND id=$2 AND active',[a.company_id,uuid(v.cost_center_id)])).rowCount)throw new Error('Cost center is not active in this company.');
        const companyMinor=convertExpense(minor,rate,currency,String(report.currency)),normalized=normalizeMerchant(merchant);
        const lineKey=`${reportId}:${normalized}:${date}:${companyMinor}`;if(expenseSeen.has(lineKey))r.duplicates.push('Possible duplicate in this file: same report, merchant, date and converted amount.');expenseSeen.add(lineKey);
        const added=reportAdds.get(reportId)??0;if(added===0){const count=Number((await c.query('SELECT count(*)::int AS n FROM expense_lines WHERE company_id=$1 AND report_id=$2',[a.company_id,reportId])).rows[0].n);reportAdds.set(reportId,count);}reportAdds.set(reportId,reportAdds.get(reportId)!+1);if(reportAdds.get(reportId)!>100)throw new Error('A report can contain at most 100 expense lines.');
        const duplicate=await c.query('SELECT 1 FROM expense_lines l JOIN expense_reports r ON r.company_id=l.company_id AND r.id=l.report_id WHERE l.company_id=$1 AND r.owner_id=$2 AND l.id<>$3 AND l.normalized_merchant=$4 AND l.expense_date=$5 AND l.company_minor=$6 AND l.removed_at IS NULL LIMIT 1',[a.company_id,a.id,'00000000-0000-0000-0000-000000000000',normalized,date,companyMinor.toString()]);if(duplicate.rowCount)r.duplicates.push('Possible duplicate: same employee, merchant, date and converted amount. Review; no row will be removed.');
      }
    }catch(e){r.errors.push((e as Error).message);}
  }
  return rows;
}
export async function handleImport(request:Request){
  const a=await actor(request,['admin','finance','employee','manager']),body=await jsonBody(request,2_200_000),type=body.type as ImportType;
  if(!['employees','categories','expenses'].includes(type))throw new HttpError(400,'Choose employees, categories or expenses.');
  if(type==='employees'||type==='categories'){if(a.role!=='admin')throw new HttpError(403,'Only administrators can import employees or categories.');}
  const csv=text(body.csv,'CSV contents',1_048_576),key=text(request.headers.get('idempotency-key'),'Idempotency-Key',120),fileHash=digest(csv);
  return transaction(async c=>{
    await c.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[a.company_id]);
    await assertWritable(c,a.company_id);
    const active=(await c.query('SELECT role FROM memberships WHERE id=$1 AND company_id=$2 AND user_id=$3 AND active FOR SHARE',[a.id,a.company_id,a.user_id])).rows[0];if(!active)throw new HttpError(403,'Company access is no longer active.');
    if((type==='employees'||type==='categories')&&active.role!=='admin')throw new HttpError(403,'Only administrators can import employees or categories.');
    // Use the company lock for expiry, admission and applying an import.
    await c.query(`DELETE FROM csv_import_batches WHERE company_id=$1 AND status='previewed'
      AND created_at<=statement_timestamp()-interval '24 hours'`,[a.company_id]);
    const old=(await c.query(`SELECT id,created_by,sha256,import_type,status,CASE WHEN status='applied' THEN result END AS result
      FROM csv_import_batches WHERE company_id=$1 AND idempotency_key=$2 FOR UPDATE`,[a.company_id,key])).rows[0];
    if(old){if(old.created_by!==a.id)throw new HttpError(409,'Import key belongs to another user.');if(old.sha256!==fileHash||old.import_type!==type)throw new HttpError(409,'This idempotency key was already used for different import contents.');if(old.status==='applied')return Response.json({batchId:old.id,applied:true,result:old.result,replayed:true});}
    const rows=await inspect(c,a,type,csv),errors=rows.filter(r=>r.errors.length),preview={rows:rows.map(r=>({row:r.row,values:r.values,errors:r.errors,duplicates:r.duplicates})),valid:rows.length-errors.length,errorCount:errors.length};
    const batchId=old?.id??randomUUID();
    if(body.action!=='apply'){
      const payload=JSON.stringify(preview);
      // Exclude the replaced row and measure both payloads in their stored form.
      const {rows:[usage]}=await c.query<{count:number;bytes:string}>(`
        SELECT count(*)::int AS count,
          COALESCE(sum(octet_length(csv)::bigint+COALESCE(octet_length(result::text),0)),0)
            + octet_length($3::text) + octet_length(($4::jsonb)::text) AS bytes
        FROM csv_import_batches WHERE company_id=$1 AND status='previewed' AND id<>$2`,
        [a.company_id,batchId,csv,payload]);
      if(usage.count>=importPreviewQuota.count||Number(usage.bytes)>importPreviewQuota.bytes){
        return Response.json({error:'This company has reached its saved CSV preview limit. Apply a valid preview or wait for previews to expire.'},{status:429});
      }
      await c.query(`INSERT INTO csv_import_batches(id,company_id,created_by,import_type,idempotency_key,sha256,csv,result)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT(id) DO UPDATE SET result=EXCLUDED.result`,
        [batchId,a.company_id,a.id,type,key,fileHash,csv,payload]);
      return Response.json({batchId,...preview});
    }
    if(errors.length)throw new HttpError(409,'Fix the row errors before applying this CSV import.');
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
        const reportId=uuid(v.report_id),report=(await c.query('SELECT r.*,c.currency AS company_currency FROM expense_reports r JOIN companies c ON c.id=r.company_id WHERE r.company_id=$1 AND r.id=$2 AND r.owner_id=$3 AND r.state=\'draft\' FOR UPDATE OF r',[a.company_id,reportId,a.id])).rows[0];if(!report)throw new HttpError(409,'An imported report changed after preview. No rows were applied.');
        const currency=v.currency||String(report.currency),minor=amountMinor(v.amount,currency),rate=currency===report.currency?'1':v.rate,rateDate=currency===report.currency?null:calendarDate(v.rate_date),companyMinor=convertExpense(minor,rate,currency,String(report.currency)),id=randomUUID();
        await c.query('INSERT INTO expense_lines(id,company_id,report_id,merchant,normalized_merchant,expense_date,category_id,purpose,billable,cost_center_id,notes,original_minor,original_currency,original_exponent,company_minor,company_currency,company_exponent,rate,rate_scaled,rate_date,entered_by,original_amount) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)',[id,a.company_id,reportId,v.merchant,normalizeMerchant(v.merchant),calendarDate(v.expense_date),v.category_id?uuid(v.category_id):null,v.purpose,['true','yes','1'].includes(v.billable.toLowerCase()),v.cost_center_id?uuid(v.cost_center_id):null,v.notes,minor.toString(),currency,exponent(currency),companyMinor.toString(),String(report.currency),exponent(String(report.currency)),rate,rateScaled(rate).toString(),rateDate,a.user_id,v.amount]);
        applied.push(id);
      }
    }
    if(type==='expenses')for(const reportId of [...new Set(rows.map(r=>uuid(r.values.report_id)))])await c.query('UPDATE expense_reports SET version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2',[a.company_id,reportId]);
    const result={batchId,appliedCount:applied.length,ids:applied};
    await c.query(`INSERT INTO csv_import_batches(id,company_id,created_by,import_type,idempotency_key,sha256,csv,status,result,applied_at)
      VALUES($1,$2,$3,$4,$5,$6,'','applied',$7::jsonb,now())
      ON CONFLICT(id) DO UPDATE SET csv='',status='applied',result=EXCLUDED.result,applied_at=EXCLUDED.applied_at`,
      [batchId,a.company_id,a.id,type,key,fileHash,JSON.stringify(result)]);
    return Response.json({...result,applied:true});
  });
}
