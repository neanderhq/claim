import { readFile } from 'node:fs/promises';
// Runtime executes this file with Node's TypeScript strip mode; the extension is required there.
// @ts-expect-error Node ESM requires the explicit TypeScript extension for this script.
import { query } from './client.ts';
const sql = await readFile(new URL('../migrations/001_claim.sql', import.meta.url), 'utf8');
await query(sql);
console.log('Claim migration applied');
