import { authGet, authPost } from '../../../../server/auth';
import { handle, sameOrigin, jsonBody } from '../../../../server/http';
export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => authGet(request)); }
export function POST(request: Request) { return handle(async () => {
  sameOrigin(request);
  const body = await jsonBody(request);
  const path = new URL(request.url).pathname;
  return authPost(request,path.replace('/api/auth/',''),body);
}); }
