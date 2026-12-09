import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.equal(origin.href, `${origin.origin}/`);
assert.equal(origin.protocol, 'https:');
assert.ok(inbox && mailToken, 'Require the disposable staging inbox');

let cookie;
async function app(path, { status = 200, method = 'GET', body, headers = {}, anonymous = false } = {}) {
  const response = await fetch(new URL(path, origin), {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: origin.origin,
      ...(!anonymous && cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  // Drain every response so consecutive requests can reuse their connection.
  const result = response.clone();
  await response.arrayBuffer();
  if (Array.isArray(status)) {
    assert.ok(status.includes(response.status), `${method} ${path} returned HTTP ${response.status}`);
  } else {
    assert.equal(response.status, status, `${method} ${path}`);
  }
  return result;
}

function session(response) {
  const value = response.headers.getSetCookie().map(part => part.split(';', 1)[0]).join('; ');
  assert.ok(value, 'Sign-in establishes a session');
  return value;
}

async function signOut() {
  const options = { method: 'POST', body: {} };
  const response = await app('/api/auth/sign-out', { ...options, status: [200, 404] });
  if (response.status === 404) {
    // The same session may already be revoked if the first reply was lost.
    await pause(1_000);
    await app('/api/auth/sign-out', { ...options, status: [200, 401] });
  }
  await app('/api/me', { status: 401 });
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

async function waitForMail(subject, link, timeout = 180_000) {
  const inspected = new Set();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const listed of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(listed.id) || !subject.test(listed.subject)) continue;
      const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (message.to.some(item => item.address === inbox) && content.includes(origin.origin + link)) return message.id;
      inspected.add(listed.id);
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);

const setupKey = process.env.NEANDER_CERTIFICATION_COMPANY_SETUP_KEY;
assert.ok(setupKey, 'Require the disposable company setup credential');
const credentials = { email: inbox, password: `Claim-${randomUUID()}` };
const name = 'Fictional Claim expense team';
await app('/api/me', { status: 401 });
const signup = { method: 'POST', body: { ...credentials, name: 'Fictional expense reviewer' } };
let signedIn = await app('/api/auth/sign-up/email', { ...signup, status: [200, 404] });
if (signedIn.status === 404) {
  await pause(1_000);
  signedIn = await app('/api/auth/sign-up/email', { ...signup, status: [200, 409] });
  if (signedIn.status === 409) {
    // Claim rejects a second signup for the same address. Prove possession
    // of the generated password before accepting a prior signup.
    signedIn = await app('/api/auth/sign-in/email', { method: 'POST', body: credentials });
  }
}
cookie = session(signedIn);

let companyId;
let messageId;
try {
  const company = await (await app('/api/setup', {
    status: 201, method: 'POST', body: { setupKey, name, currency: 'USD', receiptThresholdMinor: '1000' },
  })).json();
  companyId = company.companyId;
  assert.ok(companyId);
  const settings = await (await app('/api/settings', { headers: { 'X-Claim-Company': companyId } })).json();
  assert.equal(settings.role, 'admin');
  assert.equal(settings.company.name, name);
  assert.equal(settings.company.currency, 'USD');

  messageId = await waitForMail(/^Verify your email.*Claim$/, '/api/auth/verify-email?');
  const message = await mailbox(`/messages/${encodeURIComponent(messageId)}`);
  const found = message.text?.match(/https:\/\/[^\s<>]+/g)?.find(link => {
    const target = new URL(link);
    return target.origin === origin.origin && target.pathname === '/api/auth/verify-email';
  });
  assert.ok(found, 'Claim sends a verification link on the deployment origin');
  const verification = await fetch(found, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  assert.equal(verification.status, 302, 'Claim consumes its verification link');
  const loaded = await (await app('/api/me')).json();
  assert.equal(loaded.user.emailVerified, true);
  assert.ok(loaded.companies.some(item => item.company_id === companyId && item.role === 'admin'));
} catch (error) {
  await signOut().catch(() => {});
  throw error;
}
await signOut();

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `verified-company-owner:${companyId}` },
  database: { status: 'passed', reference: `company:${companyId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
  scheduling: { status: 'passed', reference: `scheduled-verification:${messageId}` },
  functions: { status: 'passed', reference: `claim-tick-delivery:${messageId}` },
}));
