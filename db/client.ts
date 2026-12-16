import { Pool, types, type QueryResult } from 'pg';
// DATE is a calendar value, never a local-midnight timestamp. Preserve it across time zones.
types.setTypeParser(1082, value => value);
let pool: Pool | undefined;
let passwordMutationPool: Pool | undefined;
let passwordEnrollmentPool: Pool | undefined;
let passwordResetPool: Pool | undefined;
let passwordSignInPool: Pool | undefined;
let commentNoticeReservationPool: Pool | undefined;
export function databaseConfigured(): boolean { return Boolean(process.env.DATABASE_URL); }
function connectionSettings() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL mode');
  return {connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_SSL==='require'?{rejectUnauthorized:true}:undefined};
}
export function getPool(): Pool {
  const settings=connectionSettings();
  pool ??= new Pool({...settings,max:5,connectionTimeoutMillis:5000});
  return pool;
}
export function getPasswordMutationPool(): Pool {
  passwordMutationPool ??= new Pool({...connectionSettings(),max:2,connectionTimeoutMillis:2000,allowExitOnIdle:true});
  return passwordMutationPool;
}
export function getPasswordEnrollmentPool(): Pool {
  passwordEnrollmentPool ??= new Pool({...connectionSettings(),max:2,connectionTimeoutMillis:2000,allowExitOnIdle:true});
  return passwordEnrollmentPool;
}
// Reserve recovery connections independently of settings changes and enrollment.
export function getPasswordResetPool(): Pool {
  passwordResetPool ??= new Pool({...connectionSettings(),max:2,connectionTimeoutMillis:2000,allowExitOnIdle:true});
  return passwordResetPool;
}
export function getPasswordSignInPool(): Pool {
  passwordSignInPool ??= new Pool({...connectionSettings(),max:2,connectionTimeoutMillis:2000,allowExitOnIdle:true});
  return passwordSignInPool;
}
// A comment worker holds its company lock on the main pool until handoff.
export function getCommentNoticeReservationPool(): Pool {
  commentNoticeReservationPool ??= new Pool({
    ...connectionSettings(), max:2, connectionTimeoutMillis:2000, statement_timeout:2000, allowExitOnIdle:true,
  });
  return commentNoticeReservationPool;
}
export async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<QueryResult<T>> { return getPool().query<T>(text, values); }
