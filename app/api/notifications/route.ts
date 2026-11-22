import { currentUser, requireUser } from '../../lib/auth';
import { all, now, run } from '../../lib/db';
import { errorResponse } from '../../lib/http';
export async function GET(){try{const user=requireUser(await currentUser());return Response.json({notifications:all(`SELECT id,type,status,message,created_at FROM notifications WHERE company_id=? AND user_id=? ORDER BY created_at DESC`,[user.company_id,user.id])});}catch(error){return errorResponse(error);}}
export async function PATCH(request:Request){try{const user=requireUser(await currentUser());const input=await request.json() as {id?:string};if(input.id)run(`UPDATE notifications SET status='read' WHERE id=? AND company_id=? AND user_id=?`,[input.id,user.company_id,user.id]);else run(`UPDATE notifications SET status='read' WHERE company_id=? AND user_id=?`,[user.company_id,user.id]);return Response.json({ok:true,updatedAt:now()});}catch(error){return errorResponse(error);}}
