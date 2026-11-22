import { hashPassword, hashToken } from '../../../lib/crypto';
import { now, one, run, transaction } from '../../../lib/db';
import { body, errorResponse } from '../../../lib/http';
import { required } from '../../../lib/validation';
export async function POST(request:Request){try{const input=await body(request);const token=required(input.token,'Token');const password=required(input.password,'Password');if(password.length<12)throw new Error('Password must be at least 12 characters');const invite=one<any>(`SELECT * FROM invitation_tokens WHERE token_hash=? AND used_at IS NULL AND expires_at>?`,[hashToken(token),now()]);if(!invite)throw new Error('Invitation token is invalid or expired');transaction(()=>{run(`UPDATE users SET password_hash=?,active=1 WHERE id=?`,[hashPassword(password),invite.user_id]);run(`UPDATE invitation_tokens SET used_at=? WHERE id=?`,[now(),invite.id]);});return Response.json({ok:true});}catch(error){return errorResponse(error);}}
