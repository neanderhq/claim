import { currentUser, requireUser } from '../../../../lib/auth';
import { errorResponse } from '../../../../lib/http';
import { submitClaim } from '../../../../lib/domain';
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = requireUser(await currentUser()); return Response.json({ claim: submitClaim(user,(await context.params).id) }); } catch (error) { return errorResponse(error); } }
