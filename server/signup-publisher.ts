import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { query } from '../db/client';
import { HttpError, limit } from './http';
import { publisherEmail } from './publisher';

const lookupBudget = 'auth:/api/auth/sign-up/email:publisher-lookup';
const lookupLimit = 12;
const verificationId = 'signup-publisher';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function verificationValue(email: string) {
  return hash(JSON.stringify([
    process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL,
    process.env.NEANDER_AUTH_CREDENTIAL_MODE,
    process.env.NEANDER_PUBLISHED_RUNTIME_URL,
    process.env.NEANDER_AUTH_PROJECT_ID,
    process.env.NEANDER_AUTH_TENANT_ID,
    process.env.FIREBASE_AUTH_EMULATOR_HOST,
    email,
  ]));
}

async function rememberPublisher(email: string) {
  // This marker grants mail priority only. Account and company setup still require their own proof.
  await query(`INSERT INTO auth_verification (id,identifier,value,expires_at)
    VALUES ($1,$1,$2,clock_timestamp()+interval '2 minutes')
    ON CONFLICT (identifier) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at`,
  [verificationId,verificationValue(email)]);
}

export async function isSignupPublisher(email: string) {
  try {
    await limit(lookupBudget,lookupLimit);
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 429) throw error;
    const verified = await query(`SELECT 1 FROM auth_verification
      WHERE identifier=$1 AND value=$2 AND expires_at>clock_timestamp()`,
    [verificationId,verificationValue(email)]);
    if (verified.rowCount) return true;
    throw error;
  }
  const verifiedEmail = (await publisherEmail()).toLowerCase();
  await rememberPublisher(verifiedEmail);
  return email === verifiedEmail;
}

export async function refreshSignupPublisher() {
  if (!process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL) return;
  try {
    // Only refresh under public lookup pressure. The managed scheduler has its own shared budget.
    const saturated = await query(`SELECT 1 FROM request_limits
      WHERE key=$1 AND count>=$2 AND expires_at>=clock_timestamp()`,[hash(lookupBudget),lookupLimit]);
    if (!saturated.rowCount) return;
    await limit('jobs:signup-publisher-refresh',1);

    const timer = new AbortController();
    const verifiedEmail = await Promise.race([
      publisherEmail(),
      delay(10_000,undefined,{ref:false,signal:timer.signal}),
    ]).finally(() => timer.abort());
    if (verifiedEmail === undefined) {
      console.warn('Claim publisher refresh timed out.');
      return;
    }
    await rememberPublisher(verifiedEmail.toLowerCase());
  } catch (error) {
    if (error instanceof HttpError && (error.status === 409 || error.status === 429)) return;
    console.warn('Claim could not refresh signup publisher verification.');
  }
}
