import { databaseConfigured, query } from './client';
import { demoClaims } from '../lib/demo-data';
export async function listClaims() {
  if (!databaseConfigured()) return demoClaims;
  const result = await query('SELECT id, employee_name AS employee, merchant, company_amount_minor, company_currency, status, exception_text AS exception, created_at FROM claims ORDER BY created_at DESC LIMIT 100');
  return result.rows.map((row) => ({ ...row, amount: `${(Number(row.company_amount_minor) / 100).toFixed(2)} ${row.company_currency}`, age: new Date(String(row.created_at)).toLocaleDateString() }));
}
