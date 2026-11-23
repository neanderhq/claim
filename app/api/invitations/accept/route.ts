export const dynamic = 'force-dynamic';
import { acceptInvitation } from '../../../../server/foundation';
import { handle } from '../../../../server/http';
export function POST(request: Request) { return handle(() => acceptInvitation(request)); }
