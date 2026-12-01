import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

/** An isolated inbox for the production AWS SDK's signed requests.
 * @param {{ emailResponses?: number[] }} options
 */
export async function startAwsFixture({ emailResponses = [] } = {}) {
  const inbox=[];
  const emailRequests=[];
  const responses=[...emailResponses];
  const schedules=new Map();
  const server=createServer(async(request,response)=>{
    function send(status,body){
      response.writeHead(status,{'Content-Type':'application/json'});
      response.end(JSON.stringify(body));
    }
    if(!request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 '))return send(401,{message:'Unsigned fixture request'});
    let raw='';
    for await(const chunk of request)raw+=chunk;
    const body=JSON.parse(raw||'{}');
    if(request.method==='POST'&&request.url==='/v2/email/outbound-emails'){
      if(!body.Destination?.ToAddresses?.length||!body.Destination.ToAddresses.every(address=>address.endsWith('.invalid'))||
        body.FromEmailAddress!=='sender@claim.example.invalid'||body.ConfigurationSetName!=='claim-fixture'){
        return send(400,{__type:'MessageRejected',message:'Use the fixture sender, configuration set and fictional recipients'});
      }
      const status=responses.shift()??200;
      emailRequests.push({status,recipients:body.Destination.ToAddresses,tags:body.EmailTags});
      if(status===503)return send(503,{message:'Controlled unavailable response'});
      if(status===429){
        response.setHeader('x-amzn-errortype','TooManyRequestsException');
        return send(429,{message:'Controlled provider throttle'});
      }
      const id=randomUUID();
      inbox.push({...body,id});
      return send(200,{MessageId:id});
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
  const environment={
    AWS_ACCESS_KEY_ID:'claim-fixture-access-key',AWS_SECRET_ACCESS_KEY:'claim-fixture-signing-key',
    AWS_REGION:'us-east-1',AWS_SES_CONFIGURATION_SET:'claim-fixture',NEANDER_EMAIL_FROM:'sender@claim.example.invalid',
    AWS_SCHEDULER_GROUP:'claim-fixture',AWS_SCHEDULER_EXECUTION_ROLE_ARN:'arn:aws:iam::000000000000:role/claim-fixture',
    CLAIM_TICK_FUNCTION_ARN:'arn:aws:lambda:us-east-1:000000000000:function:claim-fixture-tick',
    CLAIM_AWS_FIXTURE_ENDPOINT:'http://127.0.0.1:'+port,
  };
  return {inbox,emailRequests,schedules,environment,containerEnvironment:{...environment,CLAIM_AWS_FIXTURE_ENDPOINT:process.platform==='darwin'?'http://host.docker.internal:'+port:environment.CLAIM_AWS_FIXTURE_ENDPOINT},
    async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
