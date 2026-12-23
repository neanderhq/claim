export const dynamic = 'force-dynamic';
import { memberships } from '../../../server/foundation';
import { handle, HttpError } from '../../../server/http';
import { databaseConfigured } from '../../../db/client';
export function GET(request: Request) { return handle(() => {
  if (!databaseConfigured() || !process.env.BETTER_AUTH_URL || !process.env.NEANDER_AUTH_PROJECT_ID || !process.env.NEANDER_AUTH_TENANT_ID || !process.env.NEANDER_AUTH_API_KEY) {
    throw new HttpError(503,'Neander Expense Management account services are not configured yet. Sign-in and company data are unavailable until setup is complete.');
  }
  return memberships(request);
}); }
