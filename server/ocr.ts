// Queue/claim pattern adapted from team_esignature/server/automation.ts.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { getPool, query } from '../db/client';
import type { Extraction } from './ocr-extract';

class ExtractionTimedOut extends Error {}

export function recognizeReceipt(
  bytes:Buffer,mime:string,locale='en-GB',companyCurrency='USD',budgetMs=60000,signal?:AbortSignal,
):Promise<Extraction> {
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const built=existsSync('scripts/ocr-task.mjs');
    const child=spawn(process.execPath,built?['scripts/ocr-task.mjs']:['--import','tsx','server/ocr-task.ts'],{stdio:['pipe','pipe','pipe']});
    let output='';
    let failure:Error|undefined;
    function terminate(reason:Error){
      if(failure)return;
      failure=reason;
      child.kill('SIGKILL');
    }
    const timer=setTimeout(()=>terminate(new ExtractionTimedOut('OCR timed out. Enter fields manually or retry.')),budgetMs);
    const abort=()=>terminate(new Error('OCR database connection was lost.'));
    signal?.addEventListener('abort',abort,{once:true});
    child.stdout.on('data',chunk=>{
      if(failure)return;
      output+=chunk;
      if(output.length>100000)terminate(new Error('OCR output limit exceeded.'));
    });
    child.stderr.on('data',()=>{});
    child.stdin.on('error',()=>{});
    child.on('error',()=>{failure??=new Error('OCR worker could not start.');});
    // Keep the slot until the child has closed, including after a kill request.
    child.once('close',code=>{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      if(failure)reject(failure);
      else if(code!==0)reject(new Error('Receipt extraction failed. Enter fields manually or retry.'));
      else{
        try{resolve(JSON.parse(output));}catch{reject(new Error('OCR returned an invalid result.'));}
      }
    });
    child.stdin.end(JSON.stringify({bytes:bytes.toString('base64'),mime,locale,companyCurrency}));
  });
}

async function processNextOcrJob(receiptId:string|null,budgetMs:number){
  const client=await getPool().connect();
  const connectionLost=new AbortController();
  const onError=(error:Error)=>connectionLost.abort(error);
  client.on('error',onError);
  let slot=0;
  let discard=true;
  try{
    // Both callers use these two database-wide slots. A session lock survives
    // the committed claim and stays held independently of the receipt row.
    const admission=await client.query<{slot:number}>(`
      SELECT CASE WHEN pg_try_advisory_lock(hashtext('claim-ocr-worker'),1) THEN 1
                  WHEN pg_try_advisory_lock(hashtext('claim-ocr-worker'),2) THEN 2
                  ELSE 0 END AS slot
    `);
    slot=admission.rows[0].slot;
    discard=false;
    if(!slot){
      if(receiptId){
        // End the immediate retry's scheduling grace period so a tick can pick it up.
        await client.query("UPDATE receipt_jobs SET next_at=LEAST(next_at,now()) WHERE receipt_id=$1 AND status='queued'",[receiptId]);
      }
      return false;
    }

    const token=randomUUID();
    const job=(await client.query(`
      UPDATE receipt_jobs SET status='running',attempts=attempts+1,lease_token=$1,next_at=now()+interval '2 minutes'
      WHERE id=(SELECT id FROM receipt_jobs WHERE kind='ocr' AND status='queued' AND attempts<3
        AND (($2::uuid IS NULL AND next_at<=now()) OR receipt_id=$2)
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id,receipt_id,company_id,locale
    `,[token,receiptId])).rows[0];
    if(!job)return false;

    try{
      const receipt=(await client.query('SELECT r.original,r.mime,co.currency AS company_currency FROM receipts r JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id JOIN companies co ON co.id=r.company_id WHERE r.id=$1 AND r.company_id=$2',[job.receipt_id,job.company_id])).rows[0];
      if(!receipt)throw new Error('Receipt is unavailable.');
      const result=await recognizeReceipt(Buffer.from(receipt.original as Uint8Array),String(receipt.mime),String(job.locale),String(receipt.company_currency),budgetMs,connectionLost.signal);
      const states=[result.merchant,result.date,result.amount,result.currency].map(f=>f.state);
      const status=states.every(s=>s==='ok')?'ok':states.every(s=>s==='failed')?'failed':'uncertain';
      // OCR stores candidates only. User edits and frozen financial values are
      // never changed by asynchronous extraction, including late completions.
      await client.query('UPDATE receipt_jobs SET status=$1,result=$2,last_error=NULL,lease_token=NULL WHERE id=$3 AND lease_token=$4',[status,JSON.stringify(result),job.id,token]);
    }catch(error){
      connectionLost.signal.throwIfAborted();
      const needsLongerRun=error instanceof ExtractionTimedOut&&budgetMs<60000;
      const detail=needsLongerRun?'This receipt needs more time. Choose Retry local extraction to run it now.':error instanceof Error?error.message:'Extraction failed.';
      await client.query("UPDATE receipt_jobs SET status='failed',last_error=$1,lease_token=NULL,attempts=attempts-$4 WHERE id=$2 AND lease_token=$3",[detail,job.id,token,needsLongerRun?1:0]);
    }
    return true;
  }finally{
    try{
      if(slot&&!connectionLost.signal.aborted){
        const {rows}=await client.query<{unlocked:boolean}>("SELECT pg_advisory_unlock(hashtext('claim-ocr-worker'),$1) AS unlocked",[slot]);
        discard=!rows[0].unlocked;
      }
    }catch(error){
      discard=true;
      throw error;
    }finally{
      client.removeListener('error',onError);
      client.release(discard||connectionLost.signal.aborted);
    }
  }
}

export async function runOcrJobs(max=3,{budgetMs=60000,receiptId=null}:{budgetMs?:number;receiptId?:string|null}={}) {
  await query("UPDATE receipt_jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,last_error='Worker interrupted; extraction can retry',lease_token=NULL WHERE status='running' AND next_at<now()");
  let processed=0;
  while(processed<max&&await processNextOcrJob(receiptId,budgetMs))processed++;
  return {ocr:processed};
}
