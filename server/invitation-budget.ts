import type { PoolClient } from 'pg';
import { HttpError } from './http';

const dailyRecipients = 100;
const queuedDeliveries = 100;

// Call while holding the company row lock used by settings and CSV imports.
export async function assertInvitationCapacity(client: PoolClient, companyId: string, recipients: number, deliveries = recipients) {
  if (!deliveries) return;
  const { rows: [usage] } = await client.query<{ recent: number; queued: number }>(`
    SELECT count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS recent,
      count(*) FILTER (WHERE status IN ('pending','retry','processing','not_configured','disabled','queued')
        OR (status='uncertain' AND managed_phase IN ('unknown','receipted')))::int AS queued
    FROM delivery_jobs WHERE company_id=$1 AND event_key LIKE 'invitation:%'
  `, [companyId]);
  if (recipients && usage.recent + recipients > dailyRecipients) {
    throw new HttpError(429, `A company can invite up to ${dailyRecipients} recipients in 24 hours. Try again later.`);
  }
  if (usage.queued + deliveries > queuedDeliveries) {
    throw new HttpError(429, 'This company has too many invitations awaiting delivery. Try again later.');
  }
}
