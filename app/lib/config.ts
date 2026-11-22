import path from 'node:path';

export const config = {
  dbPath: process.env.CLAIM_DB_PATH || path.join(process.cwd(), '.data', 'claim.db'),
  storagePath: process.env.CLAIM_STORAGE_PATH || path.join(process.cwd(), '.data', 'uploads'),
  sessionTtlSeconds: Number(process.env.CLAIM_SESSION_TTL_SECONDS || 60 * 60 * 8),
  secureCookies: process.env.CLAIM_SECURE_COOKIES !== 'false' && process.env.NODE_ENV === 'production',
  ocrUrl: process.env.CLAIM_OCR_URL || '',
  smtpUrl: process.env.CLAIM_SMTP_URL || '',
};
