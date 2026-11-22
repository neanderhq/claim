import { all, now, one, run } from './db';
import { id } from './ids';
import { sendEmail } from './providers/email';
import { runOcr } from './providers/ocr';
import { readStored } from './storage';
export function enqueue(companyId: string, type: string, payload: Record<string, unknown>, runAfter = now()) { const jobId = id('job'); run(`INSERT INTO jobs(id,company_id,type,status,payload_json,run_after,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`, [jobId, companyId, type, 'queued', JSON.stringify(payload), runAfter, now(), now()]); return jobId; }
export function listJobs(companyId: string) { return all(`SELECT id,type,status,attempts,last_error,created_at,updated_at FROM jobs WHERE company_id=? ORDER BY created_at DESC`, [companyId]); }
export async function processJob(jobId: string) {
  const job = one<{id:string;company_id:string;type:string;payload_json:string;attempts:number;run_after:string}>(`SELECT * FROM jobs WHERE id=?`, [jobId]); if (!job) throw new Error('Job not found');
  if (job.run_after > now()) return { status: 'scheduled', runAfter: job.run_after };
  run(`UPDATE jobs SET status='running',attempts=attempts+1,updated_at=? WHERE id=?`, [now(), jobId]);
  try {
    const payload = JSON.parse(job.payload_json) as Record<string, string>;
    let result: {status:string;error?:string} = { status: 'complete' };
    if (['email','invitation_email','approval_email','reminder_email'].includes(job.type)) result = await sendEmail(payload.to, payload.subject, payload.text);
    if (job.type === 'ocr') { const data = await readStored(payload.storagePath, job.company_id); result = await runOcr(data, payload.mime); run(`UPDATE receipts SET ocr_status=?,ocr_json=? WHERE id=?`, [result.status, JSON.stringify(result), payload.receiptId]); }
    const status = result.status === 'sent' || result.status === 'complete' ? 'complete' : result.status;
    run(`UPDATE jobs SET status=?,last_error=?,updated_at=? WHERE id=?`, [status, result.error || null, now(), jobId]);
    return result;
  } catch (error) { const message = error instanceof Error ? error.message : 'Job failed'; run(`UPDATE jobs SET status='failed',last_error=?,updated_at=? WHERE id=?`, [message, now(), jobId]); return { status: 'failed', error: message }; }
}
