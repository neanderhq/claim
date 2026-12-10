import type { PoolClient } from 'pg';
import { HttpError } from './http';

const dailyRecipients = 100;
const queuedDeliveries = 100;

// Call while holding the company row lock used by settings and CSV imports.
export async function assertInvitationCapacity(client: PoolClient, companyId: string, recipients: number, deliveries = recipients) {
  if (!deliveries) return;
  // An expired link can release its slot while the original job still reconciles its receipt.
  const { rows: [usage] } = await client.query<{ recent: number; queued: number }>(`
    SELECT count(*) FILTER (WHERE j.created_at > now() - interval '24 hours')::int AS recent,
      count(*) FILTER (WHERE (
        j.status IN ('pending','retry','processing','not_configured','disabled','queued')
        OR (j.status='uncertain' AND j.managed_phase IN ('unknown','receipted'))
      ) AND CASE WHEN j.managed_phase IN ('unknown','receipted') THEN i.expires_at > now() ELSE true END)::int AS queued
    FROM delivery_jobs j
    LEFT JOIN invitations i ON i.company_id=j.company_id AND j.event_key='invitation:' || i.id::text
    WHERE j.company_id=$1 AND j.event_key LIKE 'invitation:%'
  `, [companyId]);
  if (recipients && usage.recent + recipients > dailyRecipients) {
    throw new HttpError(429, `A company can invite up to ${dailyRecipients} recipients in 24 hours. Try again later.`);
  }
  if (usage.queued + deliveries > queuedDeliveries) {
    throw new HttpError(429, 'This company has too many invitations awaiting delivery. Try again later.');
  }
}
