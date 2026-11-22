export function parseMoney(value: string | number): number {
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('Money must be a non-negative amount with at most 2 decimal places');
  const [whole, fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
}

export function convertMoney(minor: number, rate: string | number): number {
  const parsed = Number(rate);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('A positive conversion rate is required');
  return Math.round(minor * parsed);
}

export function formatMinor(minor: number): string {
  if (!Number.isSafeInteger(minor)) throw new Error('Money must be an integer minor-unit amount');
  return (minor / 100).toFixed(2);
}
