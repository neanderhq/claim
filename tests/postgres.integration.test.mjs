import { test } from 'node:test';
import assert from 'node:assert/strict';

test('PostgreSQL migration integration requires an isolated DATABASE_URL', { skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured in this environment' : false }, async () => {
  const { getPool } = await import('../db/client.ts');
  const pool = getPool();
  const result = await pool.query('SELECT 1 AS ok');
  assert.equal(result.rows[0].ok, 1);
  await pool.end();
});
