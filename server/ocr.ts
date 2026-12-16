// Queue/claim pattern adapted from team_esignature/server/automation.ts.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { transaction } from './transaction';
import { query } from '../db/client';
import type { Extraction } from './ocr-extract';
class ExtractionTimedOut extends Error {}
const shortScheduleTimeout='This receipt needs more time. Choose Retry local extraction to run it now.';
const maxWorkerMs=60_000;
const maxStartDelayMs=30_000;
const leaseMs=maxStartDelayMs+maxWorkerMs+30_000; // Include time for worker teardown.

export function recognizeReceipt(bytes:Buffer,mime:string,locale='en-GB',companyCurrency='USD',budgetMs=maxWorkerMs):Promise<Extraction> {
  return new Promise((resolve,reject)=>{
    const built=existsSync('scripts/ocr-task.mjs');
    const child=spawn(process.execPath,built?['scripts/ocr-task.mjs']:['--import','tsx','server/ocr-task.ts'],{stdio:['pipe','pipe','pipe']});
    let output='';
    let failure:Error|undefined;
    function terminate(error:Error){
      if(failure)return;
      failure=error;
      child.kill('SIGKILL');
    }
    const timer=setTimeout(()=>terminate(new ExtractionTimedOut('OCR timed out. Enter fields manually or retry.')),budgetMs);
    child.stdout.on('data',chunk=>{
      if(failure)return;
      output+=chunk;
      if(output.length>100000)terminate(new Error('OCR output limit exceeded.'));
    });
    child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
    child.on('error',()=>{failure??=new Error('OCR worker could not start.');});
    // The caller holds the slot until close, including after SIGKILL.
    child.once('close',code=>{
      clearTimeout(timer);
      if(failure)reject(failure);
      else if(code!==0)reject(new Error('Receipt extraction failed. Enter fields manually or retry.'));
      else{
        try{resolve(JSON.parse(output));}catch{reject(new Error('OCR returned an invalid result.'));}
      }
    });
    child.stdin.end(JSON.stringify({bytes:bytes.toString('base64'),mime,locale,companyCurrency}));
  });
}
// Slot ownership is committed alongside the job claim. Keep it separate from
// the receipt so deleting a receipt cannot free a still-running worker's slot.
async function claimOcrJob(token:string,receiptId:string|null){
  return transaction(async c=>{
    const {rows:[slot]}=await c.query<{id:number}>(`
      SELECT id FROM ocr_worker_slots
      WHERE expires_at IS NULL OR expires_at<=now()
      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    if(!slot){
      if(receiptId){
        // End the immediate retry's scheduling grace period when all slots are busy.
        await c.query("UPDATE receipt_jobs SET next_at=LEAST(next_at,now()) WHERE receipt_id=$1 AND status='queued'",[receiptId]);
      }
      return;
    }
    const {rows:[job]}=await c.query<{id:string;receipt_id:string;company_id:string;locale:string}>(`
      UPDATE receipt_jobs SET status='running',attempts=attempts+1,lease_token=$1,
        last_error=NULL,next_at=now()+$3::int*interval '1 millisecond'
      WHERE id=(SELECT id FROM receipt_jobs WHERE kind='ocr' AND attempts<3
        AND (status='queued' OR (status='failed' AND last_error=$4))
        AND (($2::uuid IS NULL AND next_at<=now()) OR receipt_id=$2)
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id,receipt_id,company_id,locale
    `,[token,receiptId,leaseMs,shortScheduleTimeout]);
    if(!job)return;
    await c.query(`
      UPDATE ocr_worker_slots SET lease_token=$1,expires_at=now()+$2::int*interval '1 millisecond'
      WHERE id=$3
    `,[token,leaseMs,slot.id]);
    return {job,slotId:slot.id};
  });
}

export async function runOcrJobs(max=3,{budgetMs=maxWorkerMs,receiptId=null}:{budgetMs?:number;receiptId?:string|null}={}) {
  await query("UPDATE receipt_jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,last_error='Worker interrupted; extraction can retry',lease_token=NULL WHERE status='running' AND next_at<now()");
  let processed=0;
  for(let i=0;i<max;i++){
    const token=randomUUID();
    const claimStarted=performance.now();
    const claim=await claimOcrJob(token,receiptId);
    if(!claim)break;
    const {job,slotId}=claim;
    try{
      const receipt=(await query('SELECT r.original,r.mime,co.currency AS company_currency FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id JOIN companies co ON co.id=r.company_id WHERE r.id=$1 AND r.company_id=$2',[job.receipt_id,job.company_id])).rows[0];
      if(!receipt)throw new Error('Receipt is unavailable.');
      const bytes=Buffer.from(receipt.original as Uint8Array);
      // Allow the full worker timeout and time for teardown before lease expiry.
      if(performance.now()-claimStarted>=maxStartDelayMs)throw new Error('OCR worker could not start in time. Retry extraction.');
      const result=await recognizeReceipt(bytes,String(receipt.mime),job.locale,String(receipt.company_currency),Math.min(budgetMs,maxWorkerMs));
      const states=[result.merchant,result.date,result.amount,result.currency].map(f=>f.state);
      const status=states.every(s=>s==='ok')?'ok':states.every(s=>s==='failed')?'failed':'uncertain';
      // OCR stores candidates only. User edits and frozen financial values are
      // never changed by asynchronous extraction, including late completions.
      await query('UPDATE receipt_jobs SET status=$1,result=$2,last_error=NULL,lease_token=NULL WHERE id=$3 AND lease_token=$4',[status,JSON.stringify(result),job.id,token]);
    }catch(error){
      const needsLongerRun=error instanceof ExtractionTimedOut&&budgetMs<maxWorkerMs;
      const detail=needsLongerRun?shortScheduleTimeout:error instanceof Error?error.message:'Extraction failed.';
      await query("UPDATE receipt_jobs SET status='failed',last_error=$1,lease_token=NULL,attempts=attempts-$4 WHERE id=$2 AND lease_token=$3",[detail,job.id,token,needsLongerRun?1:0]);
    }finally{
      await query('UPDATE ocr_worker_slots SET lease_token=NULL,expires_at=NULL WHERE id=$1 AND lease_token=$2',[slotId,token]);
    }
    processed++;
  }
  return {ocr:processed};
}
