export type Money = { amountMinor: bigint; currency: string };

function decimalParts(value: string, maxScale: number): { units: bigint; scale: number } {
  const normalized = value.trim().replace(/,/g, '');
  if (!/^[-+]?\d+(\.\d+)?$/.test(normalized)) throw new Error(`Invalid decimal: ${value}`);
  const [whole, fraction = ''] = normalized.replace(/^\+/, '').split('.');
  if (fraction.length > maxScale) throw new Error(`Too many decimal places: ${value}`);
  const sign = normalized.startsWith('-') ? -1n : 1n;
  const digits = `${whole}${fraction}`.replace(/^0+(?=\d)/, '') || '0';
  return { units: sign * BigInt(digits), scale: fraction.length };
}

export function parseMinor(value: string, scale = 2): bigint {
  const { units, scale: inputScale } = decimalParts(value, scale + 6);
  if (inputScale > scale) {
    const divisor = 10n ** BigInt(inputScale - scale);
    const quotient = units / divisor;
    const remainder = units < 0n ? -(units % divisor) : units % divisor;
    return quotient + (remainder * 2n >= divisor ? (units < 0n ? -1n : 1n) : 0n);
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
  const rateUnits = parseMinor(rate, 6);
  const rateScale = 6n;
  const numerator = minor * rateUnits;
  const divisor = 10n ** rateScale;
  const quotient = numerator / divisor;
  const remainder = numerator < 0n ? -(numerator % divisor) : numerator % divisor;
  return quotient + (remainder * 2n >= divisor ? (numerator < 0n ? -1n : 1n) : 0n);
}

export function lineTotal(quantity: string, unitAmount: string, scale = 2): bigint {
  const quantityUnits = parseMinor(quantity, 3);
  const unitMinor = parseMinor(unitAmount, scale);
  const divisor = 10n ** 3n;
  const numerator = quantityUnits * unitMinor;
  const quotient = numerator / divisor;
  const remainder = numerator < 0n ? -(numerator % divisor) : numerator % divisor;
  return quotient + (remainder * 2n >= divisor ? (numerator < 0n ? -1n : 1n) : 0n);
}
