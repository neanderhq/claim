import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
export function hashPassword(password: string) { return scryptSync(password, 'claim-password-v1', 32).toString('hex'); }
export function verifyPassword(password: string, hash: string) { const actual = Buffer.from(hashPassword(password), 'hex'); const expected = Buffer.from(hash, 'hex'); return actual.length === expected.length && timingSafeEqual(actual, expected); }
export function randomToken() { return randomBytes(32).toString('base64url'); }
export function hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }
export function sha256(buffer: Uint8Array) { return createHash('sha256').update(buffer).digest('hex'); }
