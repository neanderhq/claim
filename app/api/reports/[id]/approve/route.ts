import { currentUser, requireUser } from '../../../../lib/auth';
import { body, errorResponse } from '../../../../lib/http';
import { approveReport } from '../../../../lib/domain';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) { try { const user = requireUser(await currentUser()); const input = await body(request); const action = input.action; if (!['manager_approve','finance_approve','request_changes'].includes(action)) throw new Error('Invalid approval action'); return Response.json({ report: approveReport(user,(await context.params).id,action,input.comment,input.expectedVersion) }); } catch (error) { return errorResponse(error); } }
