import { currentUser, requireUser } from '../../lib/auth';
import { addReceipt, getClaim } from '../../lib/domain';
import { errorResponse } from '../../lib/http';
import { saveUpload } from '../../lib/storage';
export async function POST(request: Request) { try { const user = requireUser(await currentUser()); const form = await request.formData(); const claimId = String(form.get('claimId') || ''); const file = form.get('file'); if (!(file instanceof File)) throw new Error('Receipt file is required'); if (!getClaim(user,claimId)) throw new Error('Claim not found'); return Response.json({ claim: addReceipt(user,claimId,await saveUpload(file,user.company_id)) }, { status: 201 }); } catch (error) { return errorResponse(error); } }
