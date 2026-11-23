export const dynamic = 'force-dynamic';
import { settings, updateSettings } from '../../../server/foundation';
import { handle } from '../../../server/http';
export function GET(request: Request) { return handle(() => settings(request)); }
export function POST(request: Request) { return handle(() => updateSettings(request)); }
