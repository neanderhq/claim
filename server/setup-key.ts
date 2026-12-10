import { createHash, timingSafeEqual } from 'node:crypto';

export function configuredCompanySetupKey() {
  const key = process.env.COMPANY_SETUP_KEY;
  return key && key.length >= 32 ? key : undefined;
}

export function matchesCompanySetupKey(expected: string, supplied: unknown) {
  if (typeof supplied !== 'string') return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(expected), digest(supplied));
}
