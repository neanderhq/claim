import { databaseConfigured } from './client';
import { demoClaims } from '../lib/demo-data';
// Explicit, read-only preview only. DB mode must use authenticated report services.
export async function listClaims() {
  if (databaseConfigured()) throw new Error('Use authenticated report services in PostgreSQL mode.');
  return demoClaims;
}
