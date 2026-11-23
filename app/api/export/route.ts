export const dynamic = 'force-dynamic';
import { actor, handle } from '../../../server/http';
export function POST(request: Request) { return handle(async () => {
  await actor(request,['admin','finance']);
  return Response.json({ error:'Exports require approved immutable report revisions and are not available yet.' }, { status:501 });
}); }
