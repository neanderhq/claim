import { transaction } from '../../../../server/transaction';
import { auth } from '../../../../server/auth';
import { handle, sameOrigin, limit, jsonBody } from '../../../../server/http';
export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => auth().handler(request)); }
export function POST(request: Request) { return handle(async () => {
  sameOrigin(request);
  const body = await jsonBody(request);
  // Never allow a client to opt out of revoking the other sessions.
  if (new URL(request.url).pathname.endsWith('/change-password')) {
    body.revokeOtherSessions = true;
  }
  request = new Request(request.url, {method:request.method,headers:request.headers,body:JSON.stringify(body)});
  const path = new URL(request.url).pathname;
  await limit(`auth:${path}`, path.endsWith('/request-password-reset') ? 3 : path.endsWith('/sign-in/email') || path.endsWith('/sign-up/email') ? 5 : 40);
  let response: Response | undefined;
  try {
    await transaction(async () => {
      response = await auth().handler(request);
      if (response.status >= 400) throw new Error('Rollback failed authentication operation');
    });
  } catch (error) { if (!response || response.status < 400) throw error; }
  return response!;
}); }
