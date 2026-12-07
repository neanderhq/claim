import { authGet, authPost } from '../../../../server/auth';
import { handle, sameOrigin, limit, jsonBody, HttpError } from '../../../../server/http';

const authPrefix = '/api/auth/';
const actionLimits = new Map([
  ['sign-in/email', 5],
  ['sign-up/email', 5],
  ['request-password-reset', 3],
  ['reset-password', 40],
  ['send-verification-email', 40],
  ['sign-out', 40],
  ['revoke-session', 40],
  ['change-password', 40],
]);

export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => authGet(request)); }
export function POST(request: Request) { return handle(async () => {
  sameOrigin(request);
  const path = new URL(request.url).pathname;
  const action = path.startsWith(authPrefix) ? path.slice(authPrefix.length) : '';
  const actionLimit = actionLimits.get(action);
  if (actionLimit === undefined) throw new HttpError(404, 'Unknown account action.');
  const body = await jsonBody(request);
  const email=typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):'';
  const bucket = `auth:${authPrefix}${action}`;
  await limit(bucket, 400);
  await limit(`${bucket}:${email}`, actionLimit);
  return authPost(request, action, body);
}); }
