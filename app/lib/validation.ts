export function required(value: unknown, field: string) { if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`); return value.trim(); }
export function email(value: string) { const normalized = value.trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) throw new Error('A valid email is required'); return normalized; }
export function oneOf<T extends string>(value: string, values: readonly T[], field: string): T { if (!values.includes(value as T)) throw new Error(`${field} is invalid`); return value as T; }
