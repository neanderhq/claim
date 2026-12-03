import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import { appOrigin } from './config';
import { awsFixtureEndpoint } from './aws-fixture';

function tickSecret() {
  const secret=process.env.JOB_TICK_SECRET;
  return secret && secret.length>=32 ? secret : null;
}
function schedulerToken(purpose:string) {
  const secret=tickSecret();
  return secret ? createHmac('sha256',secret).update(purpose+':'+appOrigin()).digest('hex') : null;
}
export function tickToken(managed: boolean) {
  return managed ? schedulerToken('claim-scheduler') : tickSecret();
}
export function ocrTickToken() {
  return schedulerToken('claim-ocr-scheduler');
}

export function matchesTick(header: string, token: string) {
  const actual=Buffer.from(header),expected=Buffer.from('Bearer '+token);
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}

export async function registerSchedule() {
  const GroupName=process.env.AWS_SCHEDULER_GROUP;
  const tickArn=process.env.CLAIM_TICK_FUNCTION_ARN;
  const ocrArn=process.env.CLAIM_OCR_FUNCTION_ARN;
  const RoleArn=process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  if(!GroupName||!tickArn||!ocrArn||!RoleArn||!process.env.AWS_REGION)throw new Error('Claim scheduler bindings are incomplete.');
  const tick=tickToken(true),ocr=ocrTickToken();
  if(!tick||!ocr)throw new Error('Claim scheduler capability is missing.');
  const originHash=createHash('sha256').update(appOrigin()).digest('hex').slice(0,20);
  const client=new SchedulerClient({endpoint:awsFixtureEndpoint(),maxAttempts:1});
  try {
    // Register OCR before updating the existing mail and reminder schedule.
    for(const [name,Arn,token] of [['claim-ocr',ocrArn,ocr],['claim-jobs',tickArn,tick]] as const){
      const schedule={
        GroupName,Name:name+'-'+originHash,
        ScheduleExpression:'rate(1 minute)',FlexibleTimeWindow:{Mode:'OFF' as const},State:'ENABLED' as const,
        Target:{Arn,RoleArn,Input:JSON.stringify({token}),RetryPolicy:{MaximumRetryAttempts:1,MaximumEventAgeInSeconds:120}},
      };
      const signal=AbortSignal.timeout(8000);
      try {await client.send(new CreateScheduleCommand(schedule),{abortSignal:signal});}
      catch(error){
        if((error as {name?:string}).name!=='ConflictException')throw error;
        await client.send(new UpdateScheduleCommand(schedule),{abortSignal:signal});
      }
    }
  } finally {client.destroy();}
}
