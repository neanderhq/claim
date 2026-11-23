import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import { getPool } from '../db/client';
export const connection = new AsyncLocalStorage<PoolClient>();
export const transactionState = new AsyncLocalStorage<{ deliveryFailed: boolean }>();
export async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await getPool().connect(), state = {deliveryFailed:false};
  try {
    await client.query('BEGIN');
    const result = await transactionState.run(state, () => connection.run(client, () => work(client)));
    // Better Auth may catch a verification-email callback error. Never commit an
    // account/token change when its required durable message was not recorded.
    if (state.deliveryFailed) throw new Error('Required email could not be queued');
    await client.query('COMMIT'); return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
