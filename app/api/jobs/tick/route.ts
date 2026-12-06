import { authenticateTick, runManagedTick, runTick } from '../../../../server/automation';
import { handle, boundedText } from '../../../../server/http';
export const dynamic = 'force-dynamic';
export function POST(request: Request) { return handle(async () => {
  const managed=authenticateTick(request);
  await boundedText(request,1024);
  return Response.json(await (managed?runManagedTick():runTick()));
}); }
