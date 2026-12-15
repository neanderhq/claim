import { GoogleAuth } from 'google-auth-library';
import { createRequire } from 'node:module';
import { HttpError } from './http';

const google = new GoogleAuth();
const unavailable = () => new HttpError(503,'The verified Neander publisher is temporarily unavailable.');
const requireRuntime = createRequire('/run/secrets/package.json');

export async function publisherEmail() {
  const address = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  if (!address) throw new HttpError(503,'Publish in Neander before setting up your company.');
  const url = URL.parse(address);
  const local = url?.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)
    && process.env.NEANDER_AUTH_PROJECT_ID?.startsWith('demo-') && process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!url || (!local && url.protocol !== 'https:') || url.pathname !== '/cloud/auth/first-publisher'
    || url.username || url.password || url.search || url.hash) throw unavailable();
  let response: Response;
  try {
    if (process.env.NEANDER_AUTH_CREDENTIAL_MODE === 'app-pass') {
      if (url.protocol !== 'https:' || url.origin !== process.env.NEANDER_PUBLISHED_RUNTIME_URL) throw unavailable();
      const { requestFirstPublisher } = requireRuntime('./publisher.cjs') as {
        requestFirstPublisher: () => Promise<Response>;
      };
      response = await requestFirstPublisher();
    } else {
      const token = local ? undefined : await (await google.getIdTokenClient(url.href)).idTokenProvider.fetchIdToken(url.href);
      response = await fetch(url,{method:'POST',headers:token?{authorization:`Bearer ${token}`}:undefined,
        redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8_000)});
    }
  } catch { throw unavailable(); }
  if (response.status === 409) throw new HttpError(409,'The original publisher needs to verify their account in Neander.');
  if (!response.ok) throw unavailable();
  const data = await response.json();
  if (typeof data?.email !== 'string') throw unavailable();
  return data.email as string;
}
