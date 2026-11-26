export const dynamic='force-dynamic';
import { handle } from '../../../server/http';
import { listReports,mutateReport } from '../../../server/claims';
export function GET(request:Request){return handle(()=>listReports(request));}
export function POST(request:Request){return handle(()=>mutateReport(request));}
