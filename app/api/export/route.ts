export const dynamic = 'force-dynamic';
import { actor, handle } from '../../../server/http';
import { createFinanceExport, readFinanceExport } from '../../../server/claims-export';
export function POST(request: Request) { return handle(async () => {
  const a=await actor(request,['admin','finance']);
  return createFinanceExport(a);
}); }
export function GET(request:Request){return handle(async()=>{const a=await actor(request,['admin','finance']);const url=new URL(request.url);return readFinanceExport(a,url.searchParams.get('id'),url.searchParams.get('format'));});}
