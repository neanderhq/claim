import { randomToken, hashToken } from '../../../lib/crypto';
import { now, one, run } from '../../../lib/db';
import { enqueue } from '../../../lib/jobs';
import { id } from '../../../lib/ids';
import { body, errorResponse } from '../../../lib/http';
import { email, required } from '../../../lib/validation';
export async function POST(request: Request) { try { const input = await body(request); const address = email(required(input.email,'Email')); const user = one<any>(`SELECT id,company_id FROM users WHERE lower(email)=?`, [address]); if (user) { const token = randomToken(); run(`INSERT INTO password_reset_tokens(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)`, [id('reset'),user.id,hashToken(token),new Date(Date.now()+30*60*1000).toISOString(),now()]); enqueue(user.company_id,'email',{to:address,subject:'Claim password reset',text:`Use this one-time token to reset your Claim password: ${token}`}); } return Response.json({ ok: true, message: 'If the account exists, a reset job was queued.' }); } catch (error) { return errorResponse(error); } }
