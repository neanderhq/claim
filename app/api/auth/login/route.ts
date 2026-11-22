import { cookies } from 'next/headers';
import { authenticate, sessionCookie } from '../../../lib/auth';
import { body, errorResponse } from '../../../lib/http';
import { email, required } from '../../../lib/validation';
export async function POST(request: Request) { try { const input = await body(request); const token = authenticate(email(required(input.email,'Email')), required(input.password,'Password')); if (!token) return Response.json({ error: 'Invalid email or password' }, { status: 401 }); const store = await cookies(); store.set(sessionCookie(token)); return Response.json({ ok: true }); } catch (error) { return errorResponse(error); } }
