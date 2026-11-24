export const dynamic='force-dynamic';
import { handle } from '../../../../../server/http';
import { accessReceipt } from '../../../../../server/claims';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){const {id}=await params;return handle(()=>accessReceipt(request,id,true));}
