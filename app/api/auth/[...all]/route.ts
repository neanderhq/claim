import { authGet, authPost, resolveAuthPostAction } from '../../../../server/auth';
import { handle, sameOrigin, limit, jsonBody, HttpError } from '../../../../server/http';

const authPrefix = '/api/auth/';

export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => authGet(request)); }
export function POST(request: Request) { return handle(async () => {
  sameOrigin(request);
  const path = new URL(request.url).pathname;
  const action = path.startsWith(authPrefix) && resolveAuthPostAction(path.slice(authPrefix.length));
  if (!action) throw new HttpError(404, 'Unknown account action.');
  const body = await jsonBody(request);
  if (action.id === 'sign-up/email' || action.id === 'complete-sign-up') return authPost(request,action.id,body);
  const email=typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):'';
  const bucket = `auth:${authPrefix}${action.id}`;
  await limit(bucket, 400);
  await limit(`${bucket}:${email}`, action.limit);
  return authPost(request, action.id, body);
}); }
