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

async function waitForEnrollment(timeout = 180_000) {
  const inspected = new Set();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const listed of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(listed.id) || !/^Verify your email.*Neander Expense Management$/.test(listed.subject)) continue;
      inspected.add(listed.id);
      const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
      if (!message.to.some(item => item.address === inbox)) continue;
      for (const link of message.text?.match(/https:\/\/[^\s<>]+/g) ?? []) {
        const target = URL.parse(link);
        if (target?.origin !== origin.origin || target.pathname !== '/sign-up') continue;
        const token = target.searchParams.get('token');
        if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) return { id: message.id, token };
      }
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);

const credentials = { email: inbox, password: `Claim-${randomUUID()}` };
const name = 'Fictional Claim expense team';
await app('/api/me', { status: 401 });
const signup = { method: 'POST', body: { email: inbox, callbackURL: '/setup' } };
let acknowledgement = await app('/api/auth/sign-up/email', { ...signup, status: [200, 404] });
if (acknowledgement.status === 404) {
  await pause(1_000);
  acknowledgement = await app('/api/auth/sign-up/email', signup);
}
assert.equal(acknowledgement.headers.has('set-cookie'), false, 'Signup requires mailbox proof before opening a session');
await app('/api/me', { status: 401 });

const { id: messageId, token } = await waitForEnrollment();
cookie = session(await app('/api/auth/complete-sign-up', {
  method: 'POST', body: { ...credentials, token, name: 'Fictional expense reviewer' },
}));

let companyId;
try {
  const verified = await (await app('/api/me')).json();
  assert.equal(verified.user.emailVerified, true);
  assert.equal(verified.user.email, inbox);
  const company = await (await app('/api/setup', {
    status: 201, method: 'POST', body: { name, currency: 'USD', receiptThresholdMinor: '1000' },
  })).json();
  companyId = company.companyId;
  assert.ok(companyId);
  const settings = await (await app('/api/settings', { headers: { 'X-Claim-Company': companyId } })).json();
  assert.equal(settings.role, 'admin');
  assert.equal(settings.company.name, name);
  assert.equal(settings.company.currency, 'USD');

  const importCategories = async (key, csv, action = 'preview') => (await app('/api/import', {
    method: 'POST', headers: { 'X-Claim-Company': companyId, 'Idempotency-Key': key },
    body: { type: 'categories', csv, action },
  })).json();
  const rejected = await importCategories(randomUUID(), 'name,threshold_minor\nFictional meals,invalid');
  assert.equal(rejected.errorCount, 1, 'CSV preview reports the invalid category row');
  const importKey = randomUUID(), csv = 'name,threshold_minor\nFictional rail fares,5000';
  const abandoned = await importCategories(randomUUID(), csv);
  assert.equal(abandoned.valid, 1, 'A valid CSV preview can be left unapplied');
  const applied = await importCategories(importKey, csv, 'apply');
  assert.equal(applied.appliedCount, 1, 'CSV apply creates the category');
  const replay = await importCategories(importKey, csv, 'apply');
  assert.equal(replay.replayed, true, 'CSV apply replays the stored outcome');
  assert.deepEqual(replay.result, { batchId: applied.batchId, appliedCount: 1, ids: applied.ids });

  const headers = { 'X-Claim-Company': companyId };
  const draft = await (await app('/api/claims', {
    method: 'POST', headers, status: 201, body: { action: 'create', title: 'Fictional rail journey' },
  })).json();
  const report = await (await app(`/api/claims?id=${draft.id}`, { headers })).json();
  await app('/api/claims', { method: 'POST', headers, body: {
    action: 'line', reportId: draft.id, version: report.report.version,
    merchant: '  Fictional rail  ', expenseDate: '2026-11-24', amount: '5.2', currency: 'USD',
    fixtureLabel: 'unused form field',
  } });
  const updated = await (await app(`/api/claims?id=${draft.id}`, { headers })).json();
  const backup = await (await app('/api/recovery', { headers: { 'X-Claim-Company': companyId } })).json();
  assert.deepEqual(backup.tables.csv_import_batches.map(batch => [batch.id, batch.status, batch.csv]),
    [[applied.batchId, 'applied', '']], 'Company backup keeps applied outcomes and omits preview payloads');
  console.log('CSV preview exclusion and applied import replay passed');
  const edits = backup.tables.expense_line_edits.filter(edit => edit.line_id === updated.lines[0].id);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].source, 'user');
  assert.deepEqual(edits[0].values, {
    merchant: 'Fictional rail', expenseDate: '2026-11-24', categoryId: null, purpose: '', billable: false,
    costCenterId: null, notes: '', amount: '5.20', currency: 'USD', rate: '1', rateDate: null,
  }, 'Company backup retains applied expense values and omits unused form fields');
  console.log('Expense edit history projection passed');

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
