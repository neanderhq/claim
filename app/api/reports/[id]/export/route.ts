import { currentUser, requireUser, requireRole } from '../../../../lib/auth';
import { errorResponse } from '../../../../lib/http';
import { exportReport } from '../../../../lib/exports';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = requireRole(requireUser(await currentUser()),['admin','finance']); const format = new URL(request.url).searchParams.get('format') === 'pdf' ? 'pdf' : 'csv'; return Response.json({ export: await exportReport(user,(await context.params).id,format) }); } catch (error) { return errorResponse(error); } }
