import { createHash } from 'node:crypto';
export type DuplicateInput = { merchant: string; date: string; amount: string; receiptHash?: string };
export function duplicateKey(input: DuplicateInput): string { return createHash('sha256').update(`${input.receiptHash ?? ''}|${input.merchant.trim().toLowerCase()}|${input.date}|${input.amount}`).digest('hex'); }
export function isLikelyDuplicate(a: DuplicateInput, b: DuplicateInput): boolean { return duplicateKey(a) === duplicateKey(b); }
