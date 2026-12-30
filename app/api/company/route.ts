export const dynamic = 'force-dynamic';
import { handle } from '../../../server/http';
import { publicCompany } from '../../../server/logo';
/** Whose sign-in page this is, for people who are not signed in. */
export function GET() { return handle(async () => Response.json({ company: await publicCompany() })); }
