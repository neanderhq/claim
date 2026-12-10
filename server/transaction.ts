import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import { getPool } from '../db/client';
export const connection = new AsyncLocalStorage<PoolClient>();
function checkout(signal?:AbortSignal) {
  if(!signal)return getPool().connect();
  signal.throwIfAborted();
  return new Promise<PoolClient>((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    void getPool().connect().then(client=>{
      signal.removeEventListener('abort',abort);
      if(signal.aborted)client.release();
      else resolve(client);
    },error=>{
      signal.removeEventListener('abort',abort);
      reject(error);
    });
  });
}
export async function transaction<T>(work: (client: PoolClient) => Promise<T>, signal?:AbortSignal) {
  const client = await checkout(signal);
  let started=false;
  try {
    signal?.throwIfAborted();
    started=true;
    await client.query('BEGIN');
    const result = await connection.run(client, () => work(client));
    await client.query('COMMIT'); return result;
  } catch (error) { if(started)await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
