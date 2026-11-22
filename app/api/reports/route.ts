import { currentUser, requireUser } from '../../lib/auth';
import { body, errorResponse } from '../../lib/http';
import { createReport, listReports } from '../../lib/domain';
export async function GET() { try { const user = requireUser(await currentUser()); return Response.json({ reports: listReports(user) }); } catch (error) { return errorResponse(error); } }
export async function POST(request: Request) { try { const user = requireUser(await currentUser()); const input = await body(request); return Response.json({ report: createReport(user,String(input.title || ''),Array.isArray(input.claimIds) ? input.claimIds.map(String) : [],input.dueDate ? String(input.dueDate) : undefined,input.managerId ? String(input.managerId) : undefined) }, { status: 201 }); } catch (error) { return errorResponse(error); } }
