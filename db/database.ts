import { drizzle } from 'drizzle-orm/node-postgres';
import { getPool } from './client';
import { connection } from '../server/transaction';
import * as schema from './schema';
export function database() { return drizzle(connection.getStore() ?? getPool(), { schema }); }
