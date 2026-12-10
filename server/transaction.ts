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
