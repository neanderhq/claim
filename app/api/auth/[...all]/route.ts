import { authGet, authPost, withPublicIdentity } from '../../../../server/auth';
import { handle, sameOrigin, limit, jsonBody } from '../../../../server/http';
export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => withPublicIdentity(() => authGet(request))); }
export function POST(request: Request) { return handle(() => withPublicIdentity(async () => {
  sameOrigin(request);
  const body = await jsonBody(request);
  const path = new URL(request.url).pathname;
  const email=typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):'';
  await limit(`auth:${path}`,400);
  await limit(`auth:${path}:${email}`,path.endsWith('/request-password-reset')?3:path.endsWith('/sign-in/email')||path.endsWith('/sign-up/email')?5:40);
  return authPost(request,path.replace('/api/auth/',''),body);
})); }
