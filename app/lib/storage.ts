import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config';
import { sha256 } from './crypto';
import { id } from './ids';
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const allowedMime = new Set(['image/jpeg','image/png','image/webp','application/pdf']);
export async function saveUpload(file: File, companyId: string) {
  if (!allowedMime.has(file.type)) throw new Error('Only JPEG, PNG, WebP, and PDF receipts are supported');
  if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) throw new Error('Receipt must be between 1 byte and 10 MB');
  const data = new Uint8Array(await file.arrayBuffer());
  const digest = sha256(data);
  const receiptId = id('receipt');
  const targetDir = path.join(config.storagePath, companyId);
  await fs.mkdir(targetDir, { recursive: true });
  const storagePath = path.join(targetDir, `${receiptId}-${digest}`);
  await fs.writeFile(storagePath, data, { flag: 'wx' });
  return { receiptId, storagePath, digest, size: file.size, name: path.basename(file.name).slice(0, 180), mime: file.type };
}
export async function readStored(storagePath: string, companyId: string) {
  const root = path.resolve(path.join(config.storagePath, companyId));
  const resolved = path.resolve(storagePath);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Invalid file path');
  return fs.readFile(resolved);
}
