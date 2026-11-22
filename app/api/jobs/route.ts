import { currentUser, requireUser } from '../../lib/auth';
import { errorResponse } from '../../lib/http';
import { listJobs, processJob } from '../../lib/jobs';
export async function GET() { try { const user = requireUser(await currentUser()); return Response.json({ jobs: listJobs(user.company_id) }); } catch (error) { return errorResponse(error); } }
export async function POST(request: Request) { try { requireUser(await currentUser()); const input = await request.json() as { id?: string }; if (!input.id) throw new Error('Job id is required'); const result = await processJob(input.id); return Response.json(result); } catch (error) { return errorResponse(error); } }
