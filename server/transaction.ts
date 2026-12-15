import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import { getPool } from '../db/client';
export const connection = new AsyncLocalStorage<PoolClient>();
const maxPendingAbortableCheckouts=2;
let pendingAbortableCheckouts=0;
export class BackupCheckoutUnavailable extends Error {}
export class CommitUnconfirmed extends Error {}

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
async function commitWithAcknowledgement(client:PoolClient,timeoutMs:number) {
  const {promise:unavailable,reject}=Promise.withResolvers<never>();
  const timer=setTimeout(()=>reject(new Error('Commit acknowledgement timed out.')),timeoutMs);
  client.once('error',reject);
  try {
    await Promise.race([client.query('COMMIT'),unavailable]);
  } finally {
    clearTimeout(timer);
    client.removeListener('error',reject);
  }
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>, signal?:AbortSignal, pool=getPool(), commitTimeoutMs?:number) {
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
      if(commitTimeoutMs===undefined)await client.query('COMMIT');
      else {
        // Once COMMIT is sent, cancellation cannot establish whether it took effect.
        signal?.removeEventListener('abort',abort);
        try {
          await commitWithAcknowledgement(client,commitTimeoutMs);
        } catch(error) {
          discarded=true;
          client.release(true);
          throw new CommitUnconfirmed('Commit could not be confirmed.',{cause:error});
        }
      }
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
