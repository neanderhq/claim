import { createRequire } from 'node:module';
import { HttpError } from './http';

const unavailable = () => new HttpError(503,'The verified Neander publisher is temporarily unavailable.');
const requireRuntime = createRequire('/run/secrets/package.json');

async function previewOwnerEmail() {
  const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
  if (!helper) throw new HttpError(503,'Publish in Neander or open a managed Preview before setting up your company.');
  let email: unknown;
  try {
    const { requestPreviewOwner } = requireRuntime(helper) as {
      requestPreviewOwner: () => Promise<string | null>;
    };
    email = await requestPreviewOwner();
  } catch { throw unavailable(); }
  if (email === null) throw new HttpError(403,'Only the verified project owner can set up a company in Preview.');
  if (typeof email !== 'string' || !email.trim()) throw unavailable();
  return email;
}

export async function publisherEmail() {
  const address = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  if (!address) return previewOwnerEmail();
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  const url = URL.parse(address);
  const local = mode === undefined && url?.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)
    && process.env.NEANDER_AUTH_PROJECT_ID?.startsWith('demo-') && process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!url || url.pathname !== '/cloud/auth/first-publisher'
    || url.username || url.password || url.search || url.hash) throw unavailable();
  let response: Response;
  try {
    if (mode === 'app-pass') {
      const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? '');
      if (url.protocol !== 'https:' || runtime?.href !== `${url.origin}/`) throw unavailable();
      const { requestFirstPublisher } = requireRuntime('./publisher.cjs') as {
        requestFirstPublisher: () => Promise<Response>;
      };
      response = await requestFirstPublisher();
    } else if (local) {
      response = await fetch(url,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8_000)});
    } else {
      throw unavailable();
    }
  } catch { throw unavailable(); }
  if (response.status === 409) throw new HttpError(409,'The original publisher needs to verify their account in Neander.');
  if (!response.ok) throw unavailable();
  const data: unknown = await response.json().catch(() => { throw unavailable(); });
  if (typeof data !== 'object' || data === null || !('email' in data)
    || typeof data.email !== 'string' || !data.email.trim()) throw unavailable();
  return data.email;
}
