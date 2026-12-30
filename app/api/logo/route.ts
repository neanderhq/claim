export const dynamic = 'force-dynamic';
import { handle } from '../../../server/http';
import { changeLogo, readLogoFile } from '../../../server/logo';
export async function GET(request: Request) {
  try { return await readLogoFile(request); }
  catch { return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
}
export function POST(request: Request) { return handle(() => changeLogo(request)); }
