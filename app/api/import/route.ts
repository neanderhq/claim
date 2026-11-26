export const dynamic='force-dynamic';
import { handle } from '../../../server/http';
import { handleImport } from '../../../server/claim-import';
export function POST(request:Request){return handle(()=>handleImport(request));}
