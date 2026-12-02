export const dynamic='force-dynamic';
import { handle } from '../../../../../server/http';
import { accessReceipt } from '../../../../../server/claims';
import { runOcrJobs } from '../../../../../server/ocr';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  const {id}=await params;
  return handle(async()=>{
    const queued=await accessReceipt(request,id,true);
    if(new URL(request.url).searchParams.get('run')!=='now')return queued;
    const result=await runOcrJobs(1,{receiptId:id});
    return Response.json({queued:true,processed:result.ocr>0});
  });
}
