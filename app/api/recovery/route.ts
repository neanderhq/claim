export const dynamic='force-dynamic';
export const runtime='nodejs';
import { handle } from '../../../server/http';
import { backupCompany, restoreCompany } from '../../../server/claim-recovery';
export function GET(request:Request){return handle(()=>backupCompany(request));}
export function POST(request:Request){return handle(()=>restoreCompany(request));}
