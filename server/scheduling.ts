import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import { appOrigin } from './config';
import { awsFixtureEndpoint } from './aws-fixture';

export function tickToken(managed: boolean) {
  const secret=process.env.JOB_TICK_SECRET;
  if(!secret||secret.length<32)return null;
  return managed ? createHmac('sha256',secret).update('claim-scheduler:'+appOrigin()).digest('hex') : secret;
}

export function matchesTick(header: string, token: string) {
  const actual=Buffer.from(header),expected=Buffer.from('Bearer '+token);
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}

export async function registerSchedule() {
  const GroupName=process.env.AWS_SCHEDULER_GROUP;
  const Arn=process.env.CLAIM_TICK_FUNCTION_ARN;
  const RoleArn=process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  if(!GroupName||!Arn||!RoleArn||!process.env.AWS_REGION)throw new Error('Claim scheduler bindings are incomplete.');
  const token=tickToken(true);
  if(!token)throw new Error('Claim scheduler capability is missing.');
  const originHash=createHash('sha256').update(appOrigin()).digest('hex').slice(0,20);
  const schedule={
    GroupName,Name:'claim-jobs-'+originHash,
    ScheduleExpression:'rate(1 minute)',FlexibleTimeWindow:{Mode:'OFF' as const},State:'ENABLED' as const,
    Target:{Arn,RoleArn,Input:JSON.stringify({token}),RetryPolicy:{MaximumRetryAttempts:1,MaximumEventAgeInSeconds:120}},
  };
  const client=new SchedulerClient({endpoint:awsFixtureEndpoint(),maxAttempts:1});
  try {
    const signal=AbortSignal.timeout(8000);
    try { await client.send(new CreateScheduleCommand(schedule),{abortSignal:signal}); }
    catch(error) {
      if((error as {name?:string}).name!=='ConflictException')throw error;
      await client.send(new UpdateScheduleCommand(schedule),{abortSignal:signal});
    }
  } finally { client.destroy(); }
}
