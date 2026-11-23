export const dynamic = 'force-dynamic';
import { actor, handle } from '../../../server/http';
export function GET(request: Request) { return handle(async () => {
  await actor(request);
  return Response.json({ error:'Claims require complete reports and immutable revisions and are not available yet.' }, { status:501 });
}); }
export const POST = GET;
