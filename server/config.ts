export function appOrigin() {
  if (!process.env.BETTER_AUTH_URL) throw new Error('BETTER_AUTH_URL is required');
  const url = new URL(process.env.BETTER_AUTH_URL);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) throw new Error('BETTER_AUTH_URL must use HTTPS outside localhost');
  return url.origin;
}

export function receiptCapacityMultiplier() {
  const value = process.env.CLAIM_RECEIPT_CAPACITY_MULTIPLIER ?? '1';
  if (!/^[1-5]$/.test(value)) throw new Error('CLAIM_RECEIPT_CAPACITY_MULTIPLIER must be an integer from 1 to 5');
  return Number(value);
}
