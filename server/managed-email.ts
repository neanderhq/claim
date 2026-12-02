import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { Hash } from '@smithy/core/serde';
import { SignatureV4 } from '@smithy/signature-v4';
import { awsFixtureEndpoint } from './aws-fixture';

function emailEndpoint() {
  const value = process.env.NEANDER_EMAIL_API_URL;
  if (!value || !process.env.AWS_REGION) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== 'https:' && url.origin !== awsFixtureEndpoint()) return null;
  return url;
}

export function emailConfigured() { return Boolean(emailEndpoint()); }

const credentials = defaultProvider();

export async function emailRequest(key: string, body: string | undefined, transport: typeof fetch) {
  const url = emailEndpoint();
  if (!url) throw new Error('Managed email binding is unavailable');
  const posting = body !== undefined;
  url.pathname = url.pathname.replace(/\/$/, '') + '/v1/send' + (posting ? '' : '/' + encodeURIComponent(key));
  const signed = await new SignatureV4({
    credentials, region: process.env.AWS_REGION!, service: 'execute-api', sha256: Hash.bind(null, 'sha256'),
  }).sign({
    method: posting ? 'POST' : 'GET', protocol: url.protocol, hostname: url.hostname,
    path: url.pathname, headers: {
      host: url.host,
      ...(posting ? {'content-type':'application/json', 'idempotency-key':key} : {}),
    }, body,
  });
  return transport(url, {method:signed.method, headers:signed.headers, body, redirect:'error', signal:AbortSignal.timeout(8000)});
}
