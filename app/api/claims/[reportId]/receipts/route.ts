export const dynamic='force-dynamic';
export const runtime='nodejs';
import { handle } from '../../../../../server/http';
import { uploadReceipt } from '../../../../../server/claims';
export async function POST(request:Request,{params}:{params:Promise<{reportId:string}>}){const {reportId}=await params;return handle(()=>uploadReceipt(request,reportId));}
