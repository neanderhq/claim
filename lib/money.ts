import { roundHalfEven, rateScaled } from './expense-money';
export type Money = { amountMinor: bigint; currency: string };

function decimalParts(value: string, maxScale: number): { units: bigint; scale: number } {
  const normalized = value.trim().replace(/,/g, '');
  if (!/^[-+]?\d+(\.\d+)?$/.test(normalized)) throw new Error(`Invalid decimal: ${value}`);
  const [whole, fraction = ''] = normalized.replace(/^\+/, '').split('.');
  if (fraction.length > maxScale) throw new Error(`Too many decimal places: ${value}`);
  const sign = normalized.startsWith('-') ? -1n : 1n;
  const digits = `${whole.replace(/^-/,'')}${fraction}`.replace(/^0+(?=\d)/, '') || '0';
  return { units: sign * BigInt(digits), scale: fraction.length };
}

export function parseMinor(value: string, scale = 2): bigint {
  const { units, scale: inputScale } = decimalParts(value, 18);
  if (inputScale > scale) {
    const divisor = 10n ** BigInt(inputScale - scale);
    return (units<0n?-1n:1n)*roundHalfEven(units<0n?-units:units,divisor);
  }
  return units * 10n ** BigInt(scale - inputScale);
}

export function formatMinor(minor: bigint, currency: string, scale = 2): string {
  const negative = minor < 0n;
  const absolute = negative ? -minor : minor;
  const divisor = 10n ** BigInt(scale);
  const whole = absolute / divisor;
  const fraction = absolute % divisor;
  return `${negative ? '-' : ''}${whole}.${fraction.toString().padStart(scale, '0')} ${currency}`;
}

export function convertMinor(minor: bigint, rate: string): bigint {
  return (minor<0n?-1n:1n)*roundHalfEven((minor<0n?-minor:minor)*rateScaled(rate),1000000000000n);
}

export function lineTotal(quantity: string, unitAmount: string, scale = 2): bigint {
  const quantityUnits = parseMinor(quantity, 3);
  const unitMinor = parseMinor(unitAmount, scale);
  const divisor = 10n ** 3n;
  const numerator = quantityUnits * unitMinor;
  return (numerator<0n?-1n:1n)*roundHalfEven(numerator<0n?-numerator:numerator,divisor);
}
