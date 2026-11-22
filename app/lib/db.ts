import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
type SqlParam = string | number | bigint | null | Uint8Array;
import { config } from './config';
import { schema } from './migrations';

let database: DatabaseSync | undefined;
export function db(): DatabaseSync {
  if (!database) {
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
    database = new DatabaseSync(config.dbPath);
    database.exec(schema);
    for (const statement of [
      `ALTER TABLE reports ADD COLUMN manager_id TEXT REFERENCES users(id)`,
      `ALTER TABLE imports ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}'`,
    ]) { try { database.exec(statement); } catch { /* column already exists */ } }
  }
  return database;
}
export function now() { return new Date().toISOString(); }
function plain<T>(value: T): T { return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>)) as T : value; }
export function all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): T[] { return db().prepare(sql).all(...(params as SqlParam[])).map(row => plain(row)) as T[]; }
export function one<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): T | undefined { const row = db().prepare(sql).get(...(params as SqlParam[])); return row === undefined ? undefined : plain(row as T); }
export function run(sql: string, params: SqlParam[] = []) { return db().prepare(sql).run(...params); }
export function transaction<T>(fn: () => T): T { db().exec('BEGIN IMMEDIATE'); try { const result = fn(); db().exec('COMMIT'); return result; } catch (error) { db().exec('ROLLBACK'); throw error; } }
