import { createHash, randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { query } from '../db/client';
import { LOGO_BYTES, LOGO_SIDE, logoAddress } from '../lib/logo';
import { assertWritable } from './company-writable';
import { appOrigin } from './config';
import { actor, HttpError, jsonBody } from './http';
import { transaction } from './transaction';

const unusable = 'This picture cannot be used as a logo. Choose another PNG, JPEG or WebP file.';
/** Every logo gets a new address that cannot be guessed. */
export const newLogoVersion = () => randomBytes(16).toString('hex');

/** The browser draws every logo anew. This reads and draws it once more, so that only pixels are kept, whoever sent it. */
async function readLogo(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(value)) throw new HttpError(400, unusable);
  const sent = Buffer.from(value, 'base64');
  if (sent.length > LOGO_BYTES) throw new HttpError(413, 'This picture is too large. Choose a smaller one.');
  let logo: Buffer;
  try {
    const picture = sharp(sent, { limitInputPixels: LOGO_SIDE * LOGO_SIDE, failOn: 'warning' }), { format, width, height } = await picture.metadata();
    if (format !== 'png' || width > LOGO_SIDE || height > LOGO_SIDE) throw new Error('Not a logo');
    const side = Math.max(width, height);
    logo = await picture.resize(side, side, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png({ compressionLevel: 9 }).toBuffer();
  } catch { throw new HttpError(400, unusable); }
  if (logo.length > LOGO_BYTES) throw new HttpError(413, 'This picture is too large. Choose a smaller one.');
  return logo;
}

/** Saves, replaces or removes the logo of a company. Administrators only. */
export async function changeLogo(request: Request) {
  const member = await actor(request, ['admin']), body = await jsonBody(request, Math.ceil(LOGO_BYTES / 3) * 4 + 1000);
  const logo = body.image === null ? null : await readLogo(body.image), version = logo && newLogoVersion();
  return transaction(async client => {
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [member.company_id]);
    await assertWritable(client, member.company_id);
    if (!(await client.query("SELECT id FROM memberships WHERE id=$1 AND active AND role='admin'", [member.id])).rowCount) throw new HttpError(403, 'Administrator access required.');
    await client.query('UPDATE companies SET logo=$1,logo_version=$2 WHERE id=$3', [logo, version, member.company_id]);
    await client.query('INSERT INTO foundation_audit (id,company_id,actor_id,action,target) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), member.company_id, member.user_id, logo ? 'logo.saved' : 'logo.removed', member.company_id]);
    return Response.json({ saved: true, version });
  });
}

/** The picture behind a logo's address. Its address is only told to the company's people and on pages that are about it. */
export async function readLogoFile(request: Request) {
  const version = new URL(request.url).searchParams.get('v') ?? '';
  const row = /^[0-9a-f]{32}$/.test(version) ? (await query<{ logo: Buffer }>('SELECT logo FROM companies WHERE logo_version=$1', [version])).rows[0] : undefined;
  if (!row) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(new Uint8Array(row.logo), { headers: { 'Content-Type': 'image/png', 'Content-Length': String(row.logo.length), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'public, max-age=31536000, immutable' } });
}

export type PublicCompany = { name: string; logo: string };
/**
 * The company a signed-out page is about, once it has a logo: the one behind an open invitation, or the
 * only one here. With several companies nothing is told.
 */
export async function publicCompany(invitation?: string | null): Promise<PublicCompany | null> {
  const { rows } = invitation
    ? await query<{ name: string; logo_version: string | null }>(`SELECT c.name,c.logo_version FROM invitations i JOIN companies c ON c.id=i.company_id
        WHERE i.token_hash=$1 AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL`, [createHash('sha256').update(invitation).digest('hex')])
    : await query<{ name: string; logo_version: string | null }>('SELECT name,logo_version FROM companies WHERE restored_from IS NULL LIMIT 2');
  const logo = rows.length === 1 ? logoAddress(rows[0].logo_version) : null;
  return logo ? { name: rows[0].name, logo } : null;
}

/** For emails, which need the full address. */
export const emailLogo = (version: string | null | undefined) => version ? appOrigin() + logoAddress(version) : null;
