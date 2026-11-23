export const dynamic = 'force-dynamic';
import { memberships } from '../../../server/foundation';
import { handle, HttpError } from '../../../server/http';
import { databaseConfigured } from '../../../db/client';
export function GET(request: Request) { return handle(() => {
  if (!databaseConfigured() || !process.env.BETTER_AUTH_URL || !process.env.BETTER_AUTH_SECRET || process.env.BETTER_AUTH_SECRET.length < 32) {
    throw new HttpError(503,'Claim account services are not configured yet. Sign-in and company data are unavailable until setup is complete.');
  }
  return memberships(request);
}); }
