import { currentUser, requireUser } from '../../../../lib/auth';
import { body, errorResponse } from '../../../../lib/http';
import { requestReportRevision } from '../../../../lib/domain';
export async function POST(request:Request, context:{params:Promise<{id:string}>}){try{const user=requireUser(await currentUser());const input=await body(request);return Response.json({report:requestReportRevision(user,(await context.params).id,String(input.reason||'Material correction requested'))});}catch(error){return errorResponse(error);}}
