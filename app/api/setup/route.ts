export const dynamic = 'force-dynamic';
import { bootstrap } from '../../../server/foundation';
import { handle } from '../../../server/http';
export function POST(request: Request) { return handle(() => bootstrap(request)); }
