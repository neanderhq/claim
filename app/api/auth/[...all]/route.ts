import { authGet, authPost, resolveAuthPostAction } from '../../../../server/auth';
import { handle, sameOrigin, jsonBody, HttpError } from '../../../../server/http';

const authPrefix = '/api/auth/';

export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handle(() => authGet(request)); }
export function POST(request: Request) { return handle(async () => {
  sameOrigin(request);
  const path = new URL(request.url).pathname;
  const action = path.startsWith(authPrefix) && resolveAuthPostAction(path.slice(authPrefix.length));
  if (!action) throw new HttpError(404, 'Unknown account action.');
  const body = await jsonBody(request);
  return authPost(request, action, body);
}); }
