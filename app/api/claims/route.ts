import { currentUser, requireUser } from '../../lib/auth';
import { body, errorResponse } from '../../lib/http';
import { createClaim, listClaims } from '../../lib/domain';
export async function GET(request: Request) { try { const user = requireUser(await currentUser()); const params = new URL(request.url).searchParams; const search = params.get('q') || ''; return Response.json({ claims: listClaims(user, search, params.get('archived') === 'true') }); } catch (error) { return errorResponse(error); } }
export async function POST(request: Request) { try { const user = requireUser(await currentUser()); return Response.json({ claim: createClaim(user, await body(request) as any) }, { status: 201 }); } catch (error) { return errorResponse(error); } }
