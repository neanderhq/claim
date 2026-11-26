import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { sql } from 'drizzle-orm';
import { fileURLToPath } from 'node:url';
export async function migrate(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required; migrations never skip');
  const pool = new Pool({ connectionString, ssl: process.env.DATABASE_SSL === 'require' ? { rejectUnauthorized: true } : undefined });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('claim_migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS claim_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const name of (await readdir(new URL('../migrations/', import.meta.url))).filter(n => n.endsWith('.sql')).sort()) {
      const source = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
      const checksum = createHash('sha256').update(source).digest('hex');
      const applied = await client.query('SELECT checksum FROM claim_migrations WHERE name=$1', [name]);
      if (applied.rowCount) { if (applied.rows[0].checksum !== checksum) throw new Error(`Applied migration changed: ${name}`); continue; }
      await client.query(source);
      await client.query('INSERT INTO claim_migrations (name,checksum) VALUES ($1,$2)', [name,checksum]);
    }
    // Baseline the generated foundation only after legacy 001 + generated 002
    // have installed successfully with verified checksums. This keeps upgrades explicit.
    const journal = JSON.parse(await readFile(new URL('../drizzle/meta/_journal.json', import.meta.url),'utf8'));
    const baseline = journal.entries[0];
    const source = await readFile(new URL(`../drizzle/${baseline.tag}.sql`,import.meta.url),'utf8');
    await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
    await client.query('CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)');
    await client.query('INSERT INTO drizzle.__drizzle_migrations (hash,created_at) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations)',[createHash('sha256').update(source).digest('hex'),baseline.when]);
    // Apply Drizzle's generated ordered statements with its migration history,
    // using the existing transaction so the advisory lock covers the whole install.
    // No ORM internals or nested BEGIN/COMMIT are needed.
    const db = drizzle(client);
    for (const migration of readMigrationFiles({migrationsFolder:fileURLToPath(new URL('../drizzle/',import.meta.url))})) {
      const applied = await client.query('SELECT hash FROM drizzle.__drizzle_migrations WHERE created_at=$1',[migration.folderMillis]);
      if (applied.rowCount) {
        const originalBaselineHash = migration.folderMillis === baseline.when && applied.rows[0].hash === '179920605a4f9c3917f4b8be8293241a29f4f605b1d0fd53e45b2fec831baf44';
        if (applied.rows[0].hash !== migration.hash && !originalBaselineHash) throw new Error('An applied Drizzle migration changed');
        continue;
      }
      for (const statement of migration.sql) await db.execute(sql.raw(statement));
      await client.query('INSERT INTO drizzle.__drizzle_migrations(hash,created_at) VALUES ($1,$2)',[migration.hash,migration.folderMillis]);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); await pool.end(); }
}
if ((process.argv[1]?.endsWith('/db/migrate.ts') || process.argv[1]?.endsWith('/db/migrate.mjs'))) { await migrate(); console.log('Claim migrations applied'); }
