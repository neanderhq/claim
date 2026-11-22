import { cookies } from 'next/headers';
import { config } from './config';
import { hashToken, randomToken, verifyPassword } from './crypto';
import { now, one, run } from './db';
import { id } from './ids';

export type User = { id: string; company_id: string; team_id: string | null; email: string; name: string; role: 'admin'|'finance'|'manager'|'employee'; active: number; company_name: string; company_currency: string };
const cookieName = 'claim_session';

export function authenticate(email: string, password: string) {
  const row = one<{id:string;password_hash:string;active:number}>(`SELECT id,password_hash,active FROM users WHERE lower(email)=lower(?)`, [email]);
  if (!row || !row.active || !verifyPassword(password, row.password_hash)) return null;
  const token = randomToken();
  run(`INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)`, [id('ses'), row.id, hashToken(token), new Date(Date.now() + config.sessionTtlSeconds * 1000).toISOString(), now()]);
  return token;
}

export function userFromToken(token: string | undefined): User | null {
  if (!token) return null;
  return one<User>(`SELECT u.id,u.company_id,u.team_id,u.email,u.name,u.role,u.active,c.name company_name,c.currency company_currency FROM sessions s JOIN users u ON u.id=s.user_id JOIN companies c ON c.id=u.company_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.active=1`, [hashToken(token), now()]) || null;
}
export async function currentUser() { const store = await cookies(); return userFromToken(store.get(cookieName)?.value); }
export function sessionCookie(token: string) { return { name: cookieName, value: token, httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge: config.sessionTtlSeconds }; }
export function clearSession(token: string | undefined) { if (token) run(`UPDATE sessions SET revoked_at=? WHERE token_hash=?`, [now(), hashToken(token)]); }
export function requireUser(user: User | null) { if (!user) throw new Error('UNAUTHENTICATED'); return user; }
export function requireRole(user: User, roles: User['role'][]) { if (!roles.includes(user.role)) throw new Error('FORBIDDEN'); return user; }
export { cookieName };
