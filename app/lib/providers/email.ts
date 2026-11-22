import { config } from '../config';
export async function sendEmail(to: string, subject: string, text: string) {
  if (!config.smtpUrl) return { status: 'blocked' as const, error: 'SMTP provider is not configured; no email was sent.' };
  try {
    const response = await fetch(config.smtpUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, subject, text }) });
    if (!response.ok) return { status: 'failed' as const, error: `Email provider returned HTTP ${response.status}` };
    return { status: 'sent' as const };
  } catch (error) { return { status: 'failed' as const, error: error instanceof Error ? error.message : 'Email provider request failed' }; }
}
