import { currentUser, requireRole, requireUser } from '../../../../lib/auth';
import { now, one, run } from '../../../../lib/db';
import { errorResponse } from '../../../../lib/http';
export async function POST(request:Request, context:{params:Promise<{id:string}>}){try{const user=requireRole(requireUser(await currentUser()),['admin','finance']);const reportId=(await context.params).id;const input=await request.json().catch(()=>({}));const archived=!input.restore;const report=one(`SELECT id FROM reports WHERE id=? AND company_id=?`,[reportId,user.company_id]);if(!report)throw new Error('Report not found');run(`UPDATE reports SET archived_at=?,updated_at=? WHERE id=?`,[archived?now():null,now(),reportId]);return Response.json({ok:true,archived});}catch(error){return errorResponse(error);}}
