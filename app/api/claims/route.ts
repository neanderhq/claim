import { NextResponse } from 'next/server';
import { databaseConfigured, query } from '../../../db/client';
import { listClaims } from '../../../db/repository';
export async function GET() { try { return NextResponse.json({ mode: databaseConfigured() ? 'postgres' : 'demo', claims: await listClaims() }); } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Database unavailable' }, { status: 503 }); } }
export async function POST(request: Request) {
  if (!databaseConfigured()) return NextResponse.json({ error: 'Demo mode is read-only; set DATABASE_URL to persist claims.' }, { status: 503 });
  const body = await request.json() as { id?: string; companyId?: string; employeeId?: string; employeeName?: string; merchant?: string; amountMinor?: number; currency?: string; businessPurpose?: string };
  if (!body.id || !body.companyId || !body.employeeId || !body.employeeName || !body.merchant || !Number.isInteger(body.amountMinor) || !body.currency || !body.businessPurpose) return NextResponse.json({ error: 'id, companyId, employeeId, employeeName, merchant, amountMinor, currency and businessPurpose are required' }, { status: 400 });
  await query('INSERT INTO claims (id, company_id, employee_id, employee_name, merchant, status, company_amount_minor, company_currency, original_amount_minor, original_currency, business_purpose) VALUES ($1,$2,$3,$4,$5,\'draft\',$6,$7,$6,$7,$8)', [body.id, body.companyId, body.employeeId, body.employeeName, body.merchant, body.amountMinor, body.currency, body.businessPurpose]);
  return NextResponse.json({ id: body.id, status: 'draft' }, { status: 201 });
}
