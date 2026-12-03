import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

/** @param {{ emailResponses?: (number|'lost')[], autoAccept?: boolean }} options */
export async function startAwsFixture({ emailResponses = [], autoAccept = true } = {}) {
  const inbox=[];
  const emailRequests=[];
  const receiptReads=[];
  const receipts=new Map();
  const responses=[...emailResponses];
  const schedules=new Map();

  /** @param {string} key @param {{acknowledge?:boolean,retryAt?:number}} options */
  function submitToSes(key, options = {}) {
    const {acknowledge=true,retryAt}=options;
    const job=receipts.get(key);
    const id=randomUUID();
    inbox.push({...JSON.parse(job.body),id,key});
    job.receipt=acknowledge?{status:'accepted',provider_message_id:id}:{status:'uncertain',...(retryAt?{retry_at:retryAt}:{})};
    return id;
  }
  function feedback(key,id) {
    const job=receipts.get(key);
    if(job.receipt.status==='uncertain')job.receipt={status:'accepted',provider_message_id:id};
  }
  const server=createServer(async(request,response)=>{
    function send(status,body){
      response.writeHead(status,{'Content-Type':'application/json'});
      response.end(JSON.stringify(body));
    }
    const auth=request.headers.authorization??'';
    if(!auth.startsWith('AWS4-HMAC-SHA256 '))return send(401,{message:'Unsigned fixture request'});
    let raw='';
    for await(const chunk of request)raw+=chunk;
    const body=JSON.parse(raw||'{}');
    if(request.url==='/v1/send' || request.url?.startsWith('/v1/send/')){
      if(!/Credential=claim-fixture-access-key\/\d{8}\/us-east-1\/execute-api\/aws4_request/.test(auth)){
        return send(401,{message:'Managed mail requires the execute-api signing scope'});
      }
      if(request.method==='GET'){
        const key=decodeURIComponent(request.url.slice('/v1/send/'.length));
        receiptReads.push(key);
        const job=receipts.get(key);
        return job?send(200,job.receipt):send(404,{error:'Unknown send attempt'});
      }
      const key=request.headers['idempotency-key'];
      if(request.method!=='POST'||request.url!=='/v1/send'||typeof key!=='string'||!/^[A-Za-z0-9._:~-]{1,128}$/.test(key)||
         !auth.includes('idempotency-key')||!body.to?.length||!body.to.every(address=>address.endsWith('.invalid'))||
         !body.subject||!body.text||!body.html){
        return send(400,{error:'Use a signed, fictional managed email with both alternatives'});
      }
      const prior=receipts.get(key), next=responses.shift();
      const status=next??(prior?(prior.body===raw?200:409):202);
      emailRequests.push({status,key,body:raw,recipients:body.to});
      if(status===503||status===429)return send(status,{error:'Controlled gateway response'});
      if(status===409)return send(409,{error:'The key was already used with a different payload'});
      if(prior)return send(200,prior.receipt);
      receipts.set(key,{body:raw,receipt:{status:'queued'}});
      if(autoAccept)submitToSes(key);
      if(status==='lost'){response.destroy();return;}
      return send(202,{status:'queued'});
    }
    if(request.url?.startsWith('/schedules/')&&['POST','PUT'].includes(request.method)){
      const path=request.url.split('?')[0];
      if(request.method==='POST'&&schedules.has(path)){
        response.setHeader('x-amzn-errortype','ConflictException');
        return send(409,{message:'Fixture schedule exists'});
      }
      schedules.set(path,body);
      return send(200,{ScheduleArn:'arn:aws:scheduler:us-east-1:000000000000:schedule/claim-fixture/tick'});
    }
    return send(404,{message:'Unknown fixture operation'});
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  const url='http://127.0.0.1:'+port;
  const containerUrl=process.platform==='darwin'?'http://host.docker.internal:'+port:url;
  const environment={
    AWS_ACCESS_KEY_ID:'claim-fixture-access-key',AWS_SECRET_ACCESS_KEY:'claim-fixture-signing-key',AWS_REGION:'us-east-1',
    NEANDER_EMAIL_API_URL:url,CLAIM_AWS_FIXTURE_ENDPOINT:url,
    AWS_SCHEDULER_GROUP:'claim-fixture',AWS_SCHEDULER_EXECUTION_ROLE_ARN:'arn:aws:iam::000000000000:role/claim-fixture',
    CLAIM_TICK_FUNCTION_ARN:'arn:aws:lambda:us-east-1:000000000000:function:claim-fixture-tick',
    CLAIM_OCR_FUNCTION_ARN:'arn:aws:lambda:us-east-1:000000000000:function:claim-fixture-ocr',
  };
  return {inbox,emailRequests,receiptReads,receipts,submitToSes,feedback,schedules,environment,
    containerEnvironment:{...environment,CLAIM_AWS_FIXTURE_ENDPOINT:containerUrl,NEANDER_EMAIL_API_URL:containerUrl},
    async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
