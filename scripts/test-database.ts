import { Pool } from 'pg';
import { spawnSync } from 'node:child_process';
import { migrate } from '../db/migrate';
import { startAuthEmulator } from './test-native-auth.mjs';
const raw = process.env.TEST_DATABASE_URL;
if (!raw) throw new Error('TEST_DATABASE_URL is required; database acceptance never skips. Use an isolated local database named claim_test_<name>.');
const target = new URL(raw), name = target.pathname.slice(1);
if (!['localhost','127.0.0.1','[::1]'].includes(target.hostname) || !/^claim_test_[a-z0-9_]{1,40}$/.test(name) || target.search || target.hash) throw new Error('Refusing to drop database: only a local, safely named claim_test_<name> database without connection overrides is allowed.');
if (process.env.DATABASE_URL && new URL(process.env.DATABASE_URL).pathname === target.pathname) throw new Error('Refusing to drop the configured application database.');
const adminURL = new URL(target); adminURL.pathname='/postgres';
const admin = new Pool({ connectionString:adminURL.href });
try {
  // Identifier is strictly validated above. No wildcard, shared DB or production URL.
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
} finally {await admin.end();}
await migrate(raw);
await migrate(raw); // Replay must be a no-op with the same migration checksums.
const suites = process.argv.includes('--claims-only') ? ['tests/claims.integration.ts'] : process.argv.includes('--small-only') ? ['tests/small-company.integration.ts'] : ['tests/foundation.integration.ts','tests/claims.integration.ts','tests/small-company.integration.ts'];
const fixture = await startAuthEmulator();
try {
  const env:NodeJS.ProcessEnv = {...process.env,...fixture.environment,NODE_ENV:'test',DATABASE_URL:raw,BETTER_AUTH_URL:'http://127.0.0.1:3000',BETTER_AUTH_SECRET:'isolated-test-secret-with-at-least-32-characters',EMAIL_OUTBOX_KEY:'1'.repeat(64),NEANDER_EMAIL_API_URL:''};
  for (const suite of suites) {
    // Keep suites in separate, ordered processes so their database fixtures cannot race.
    const child = spawnSync(process.execPath,['--import','tsx','--test','--test-concurrency=1',suite], { timeout:840000, stdio:'inherit', env });
    if (child.status !== 0) process.exitCode = child.status ?? 1;
  }
} finally { await fixture.close(); }
