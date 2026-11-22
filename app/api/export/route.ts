import { NextResponse } from 'next/server';
import { toCsv } from '../../../lib/csv';
export async function POST(request: Request) {
  const role = request.headers.get('x-claim-role');
  if (role !== 'finance' && role !== 'admin') return NextResponse.json({ error: 'Finance or admin role required' }, { status: 403 });
  const body = await request.json() as { reportId?: string; revisionId?: string; rows?: Record<string, unknown>[]; approvalHistory?: string };
  if (!body.reportId || !body.revisionId || !Array.isArray(body.rows)) return NextResponse.json({ error: 'reportId, revisionId and rows are required' }, { status: 400 });
  const rows = body.rows.map(row => ({ report_id: body.reportId, revision_id: body.revisionId, approval_history: body.approvalHistory ?? '', ...row }));
  return new Response(toCsv(rows), { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="claim-${body.reportId}-${body.revisionId}.csv"` } });
}
