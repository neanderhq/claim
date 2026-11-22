import { cookies } from 'next/headers';
import { clearSession, cookieName } from '../../../lib/auth';
export async function POST() { const store = await cookies(); clearSession(store.get(cookieName)?.value); store.delete(cookieName); return Response.json({ ok: true }); }
