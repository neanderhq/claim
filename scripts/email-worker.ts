import { databaseConfigured, getPool } from '../db/client';
import { runJobs } from '../server/automation';
export { runJobs as deliverBatch } from '../server/automation';
if (process.argv[1]?.endsWith('/scripts/email-worker.ts') || process.argv[1]?.endsWith('/scripts/email-worker.mjs')) {
  try { await runJobs(); } finally { if (databaseConfigured()) await getPool().end(); }
}
