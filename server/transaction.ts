import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import { getPool } from '../db/client';
export const connection = new AsyncLocalStorage<PoolClient>();
export async function transaction<T>(work: (client: PoolClient) => Promise<T>, pool = getPool()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await connection.run(client, () => work(client));
    await client.query('COMMIT'); return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
