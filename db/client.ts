import { Pool, types, type QueryResult } from 'pg';
// DATE is a calendar value, never a local-midnight timestamp. Preserve it across time zones.
types.setTypeParser(1082, value => value);
let pool: Pool | undefined;
export function databaseConfigured(): boolean { return Boolean(process.env.DATABASE_URL); }
export function getPool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL mode');
  pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 5000,
    ssl: process.env.DATABASE_SSL === 'require' ? { rejectUnauthorized: true } : undefined });
  return pool;
}
export async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<QueryResult<T>> { return getPool().query<T>(text, values); }
