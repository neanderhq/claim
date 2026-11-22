import { Pool, type QueryResult } from 'pg';
let pool: Pool | undefined;
export function databaseConfigured(): boolean { return Boolean(process.env.DATABASE_URL); }
export function getPool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL mode');
  pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl: process.env.DATABASE_SSL === 'require' ? { rejectUnauthorized: false } : undefined });
  return pool;
}
export async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<QueryResult<T>> { return getPool().query<T>(text, values); }
