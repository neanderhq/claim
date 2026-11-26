import { databaseConfigured, getPool } from '../db/client';
import { runTick } from '../server/automation';
export { runTick as deliverBatch } from '../server/automation';
if (process.argv[1]?.endsWith('/scripts/email-worker.ts') || process.argv[1]?.endsWith('/scripts/email-worker.mjs')) {
  try { await runTick(); } finally { if (databaseConfigured()) await getPool().end(); }
}
