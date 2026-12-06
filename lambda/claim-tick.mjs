// EventBridge Scheduler invokes this function with the project callback capability.
export async function handler(event) {
  if(!process.env.CLAIM_TICK_URL||typeof event?.token!=='string'||!/^[a-f0-9]{64}$/.test(event.token)){
    throw new Error('Invalid Claim scheduler invocation');
  }
  const response=await fetch(process.env.CLAIM_TICK_URL,{
    method:'POST',headers:{Authorization:'Bearer '+event.token},signal:AbortSignal.timeout(26000),redirect:'error',
  });
  if(!response.ok)throw new Error('Claim scheduler callback failed ('+response.status+')');
  return response.json();
}
