// Financial calculations use decimal strings and BigInt only. ISO exponents come
// from the pinned runtime's Intl currency data, rather than assuming two digits.
export const MAX_MINOR = 9223372036854775807n;
export function exponent(currency:string) {
  if (!Intl.supportedValuesOf('currency').includes(currency)) throw new Error('Choose a supported ISO currency.');
  return new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits!;
}
export function amountMinor(value:string,currency:string) {
  const exp=exponent(currency);
  if (!/^\d{1,19}(?:\.\d{1,18})?$/.test(value)) throw new Error('Enter a positive decimal amount without separators.');
  const [whole,fraction='']=value.split('.');
  if(fraction.length>exp)throw new Error(`${currency} allows at most ${exp} decimal places.`);
  const minor=BigInt(whole+fraction.padEnd(exp,'0'));
  if (minor>MAX_MINOR) throw new Error('Amount exceeds the supported range.');
  return minor;
}
export function rateScaled(value:string) {
  if (!/^\d{1,9}(?:\.\d{1,12})?$/.test(value)) throw new Error('Rate must be a positive decimal with at most 12 fractional digits.');
  const [whole,fraction='']=value.split('.');
  const scaled=BigInt(whole)*1000000000000n+BigInt(fraction.padEnd(12,'0'));
  if (scaled<=0n || scaled>MAX_MINOR) throw new Error('Rate is outside the supported range.');
  return scaled;
}
export function roundHalfEven(numerator:bigint,denominator:bigint) {
  if(denominator<=0n || numerator<0n) throw new Error('Invalid financial ratio.');
  const q=numerator/denominator,r=numerator%denominator;
  return q+(r*2n>denominator || (r*2n===denominator && q%2n===1n)?1n:0n);
}
export function convertExpense(minor:bigint,rate:string,original:string,company:string) {
  const value=roundHalfEven(minor*rateScaled(rate)*10n**BigInt(exponent(company)),1000000000000n*10n**BigInt(exponent(original)));
  if (value>MAX_MINOR) throw new Error('Converted amount exceeds the supported range.');
  return value;
}
export function decimalAmount(minor:string|bigint,currency:string) {
  const exp=exponent(currency),value=BigInt(minor),scale=10n**BigInt(exp);
  return exp===0?value.toString():`${value/scale}.${(value%scale).toString().padStart(exp,'0')}`;
}
export const stableJson=(value:unknown):string=>value instanceof Date?JSON.stringify(value.toISOString()):Array.isArray(value)?`[${value.map(stableJson).join(',')}]`:value&&typeof value==='object'?`{${Object.entries(value as Record<string,unknown>).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`:JSON.stringify(value)??'null';
export function normalizeMerchant(value:string) {return value.normalize('NFKC').trim().replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/g,' ').toLocaleLowerCase('und');}
export function calendarDate(value:unknown):string|null {
  if(value===undefined || value===null || value==='')return null;
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw new Error('Use a valid calendar date (YYYY-MM-DD).');
  return value;
}
