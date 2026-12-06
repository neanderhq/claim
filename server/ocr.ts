// Queue/claim pattern adapted from team_esignature/server/automation.ts.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { transaction } from './transaction';
import { query } from '../db/client';
import type { Extraction } from './ocr-extract';
class ExtractionTimedOut extends Error {}
export function recognizeReceipt(bytes:Buffer,mime:string,locale='en-GB',companyCurrency='USD',budgetMs=60000):Promise<Extraction> {
  return new Promise((resolve,reject)=>{
    const built=existsSync('scripts/ocr-task.mjs');
    const child=spawn(process.execPath,built?['scripts/ocr-task.mjs']:['--import','tsx','server/ocr-task.ts'],{stdio:['pipe','pipe','pipe']});
    let output='',settled=false;
    const timer=setTimeout(()=>{child.kill('SIGKILL');finish(new ExtractionTimedOut('OCR timed out. Enter fields manually or retry.'));},budgetMs);
    function finish(error?:Error){if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else{try{resolve(JSON.parse(output));}catch{reject(new Error('OCR returned an invalid result.'));}}}
    child.stdout.on('data',chunk=>{output+=chunk;if(output.length>100000){child.kill('SIGKILL');finish(new Error('OCR output limit exceeded.'));}});
    child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
    child.on('error',()=>finish(new Error('OCR worker could not start.')));
    child.on('close',code=>finish(code===0?undefined:new Error('Receipt extraction failed. Enter fields manually or retry.')));
    child.stdin.end(JSON.stringify({bytes:bytes.toString('base64'),mime,locale,companyCurrency}));
  });
}
export async function runOcrJobs(max=3,{budgetMs=60000,receiptId=null}:{budgetMs?:number;receiptId?:string|null}={}) {
  await query("UPDATE receipt_jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,last_error='Worker interrupted; extraction can retry',lease_token=NULL WHERE status='running' AND next_at<now()");
  let processed=0;
  for(let i=0;i<max;i++){
    const token=randomUUID();
    const job=await transaction(async c=>(await c.query("UPDATE receipt_jobs SET status='running',attempts=attempts+1,lease_token=$1,next_at=now()+interval '2 minutes' WHERE id=(SELECT id FROM receipt_jobs WHERE kind='ocr' AND status='queued' AND attempts<3 AND (($2::uuid IS NULL AND next_at<=now()) OR receipt_id=$2) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *",[token,receiptId])).rows[0]);
    if(!job)break;
    try{
      const receipt=(await query('SELECT r.original,r.mime,co.currency AS company_currency FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id JOIN companies co ON co.id=r.company_id WHERE r.id=$1 AND r.company_id=$2',[job.receipt_id,job.company_id])).rows[0];
      if(!receipt)throw new Error('Receipt is unavailable.');
      const result=await recognizeReceipt(Buffer.from(receipt.original as Uint8Array),String(receipt.mime),String(job.locale),String(receipt.company_currency),budgetMs);
      const states=[result.merchant,result.date,result.amount,result.currency].map(f=>f.state);
      const status=states.every(s=>s==='ok')?'ok':states.every(s=>s==='failed')?'failed':'uncertain';
      // OCR stores candidates only. User edits and frozen financial values are
      // never changed by asynchronous extraction, including late completions.
      await query('UPDATE receipt_jobs SET status=$1,result=$2,last_error=NULL,lease_token=NULL WHERE id=$3 AND lease_token=$4',[status,JSON.stringify(result),job.id,token]);
    }catch(error){
      const needsLongerRun=error instanceof ExtractionTimedOut&&budgetMs<60000;
      const detail=needsLongerRun?'This receipt needs more time. Choose Retry local extraction to run it now.':error instanceof Error?error.message:'Extraction failed.';
      await query("UPDATE receipt_jobs SET status='failed',last_error=$1,lease_token=NULL,attempts=attempts-$4 WHERE id=$2 AND lease_token=$3",[detail,job.id,token,needsLongerRun?1:0]);
    }
    processed++;
  }
  return {ocr:processed};
}
