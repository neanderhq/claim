import { authGet, authPost } from '../../../../server/auth';
import { handle, sameOrigin, limit, jsonBody } from '../../../../server/http';
export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => authGet(request)); }
export function POST(request: Request) { return handle(async () => {
  sameOrigin(request);
  const body = await jsonBody(request);
  const path = new URL(request.url).pathname;
  const action = path.replace('/api/auth/','');
  if (action === 'complete-sign-up') return authPost(request,action,body);
  const email=typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):'';
  await limit(`auth:${path}`,400);
  await limit(`auth:${path}:${email}`,path.endsWith('/request-password-reset')?3:path.endsWith('/sign-in/email')||path.endsWith('/sign-up/email')?5:40);
  return authPost(request,action,body);
}); }
