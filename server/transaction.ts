import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import { getPool } from '../db/client';
export const connection = new AsyncLocalStorage<PoolClient>();
const maxPendingAbortableCheckouts=2;
let pendingAbortableCheckouts=0;
export class BackupCheckoutUnavailable extends Error {}

function checkout(pool:Pool,signal?:AbortSignal) {
  if(!signal)return pool.connect();
  signal.throwIfAborted();
  if(pendingAbortableCheckouts>=maxPendingAbortableCheckouts)throw new BackupCheckoutUnavailable('Backup database checkouts are still pending.');
  pendingAbortableCheckouts++;
  return new Promise<PoolClient>((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    const settled=()=>{
      pendingAbortableCheckouts--;
      signal.removeEventListener('abort',abort);
    };
    void Promise.resolve().then(()=>pool.connect()).then(client=>{
      settled();
      if(signal.aborted)client.release();
      else resolve(client);
    },error=>{
      settled();
      reject(new BackupCheckoutUnavailable('Backup database checkout failed.',{cause:error}));
    });
  });
}
export async function transaction<T>(work: (client: PoolClient) => Promise<T>, signal?:AbortSignal, pool=getPool()) {
  const client = await checkout(pool,signal);
  let discarded=false;
  const {promise:deadline,reject}=Promise.withResolvers<never>();
  const abort=()=>{
    discarded=true;
    client.release(true);
    reject(signal?.reason);
  };
  async function run() {
    let started=false;
    try {
      signal?.throwIfAborted();
      started=true;
      await client.query('BEGIN');
      signal?.throwIfAborted();
      const result=await connection.run(client,()=>work(client));
      signal?.throwIfAborted();
      await client.query('COMMIT');
      return result;
    } catch(error) {
      if(started&&!discarded)await client.query('ROLLBACK');
      throw error;
    }
  }
  signal?.addEventListener('abort',abort,{once:true});
  try {
    if(signal?.aborted) {
      abort();
      return await deadline;
    }
    return await (signal ? Promise.race([run(),deadline]) : run());
  } finally {
    signal?.removeEventListener('abort',abort);
    if(!discarded)client.release();
  }
}
