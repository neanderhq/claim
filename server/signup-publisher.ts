import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { query } from '../db/client';
import { HttpError, limit } from './http';
import { publisherEmail } from './publisher';

const marker = 'signup-publisher';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function publisherScope() {
  return digest(JSON.stringify([
    process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL,
    process.env.NEANDER_AUTH_CREDENTIAL_MODE,
    process.env.NEANDER_PUBLISHED_RUNTIME_URL,
    process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER,
    process.env.NEANDER_AUTH_PROJECT_ID,
    process.env.NEANDER_AUTH_TENANT_ID,
    process.env.FIREBASE_AUTH_EMULATOR_HOST,
  ])) + ':';
}

async function rememberPublisher(scope: string, email: string) {
  // The marker only grants email queue priority. Setup still verifies the signed-in user.
  await query(`INSERT INTO auth_verification (id,identifier,value,expires_at)
    VALUES ($1,$1,$2,clock_timestamp()+interval '5 minutes')
    ON CONFLICT (identifier) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at`,
  [marker,scope+digest(email)]);
}

export async function isSignupPublisher(email: string) {
  const scope = publisherScope();
  const reserved = await query(`SELECT 1 FROM auth_verification
    WHERE identifier=$1 AND value=$2 AND expires_at>clock_timestamp()`,[marker,scope+digest(email)]);
  if (reserved.rowCount) return true;

  await limit('auth:/api/auth/sign-up/email:publisher-lookup',12);
  const verified = (await publisherEmail()).toLowerCase();
  await rememberPublisher(scope,verified);
  return email === verified;
}

export async function refreshSignupPublisher() {
  if (!process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL && !process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER) return;
  const scope = publisherScope();
  try {
    // Start refreshing while three minutes remain, to cover tick jitter, one skipped tick and lookup latency.
    const fresh = await query(`SELECT 1 FROM auth_verification WHERE identifier=$1
      AND starts_with(value,$2) AND expires_at>clock_timestamp()+interval '3 minutes'`,[marker,scope]);
    if (fresh.rowCount) return;
    await limit('jobs:signup-publisher-refresh',1);

    const timeout = new AbortController();
    const email = await Promise.race([
      publisherEmail(),
      delay(10_000,undefined,{ref:false,signal:timeout.signal}),
    ]).finally(() => timeout.abort());
    if (email === undefined) console.warn('Claim signup publisher refresh timed out.');
    else await rememberPublisher(scope,email.toLowerCase());
  } catch (error) {
    if (error instanceof HttpError && [403,409,429].includes(error.status)) return;
    console.warn('Claim could not refresh signup publisher verification.');
  }
}
