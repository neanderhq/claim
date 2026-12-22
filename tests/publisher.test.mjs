import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import { publisherEmail } from '../server/publisher.ts';

const origin = 'https://runtime.example.test';
const action = '/cloud/auth/first-publisher';
const previewHelper = '/runtime/preview.cjs';
const email = 'owner@example.test';

function publisherFixture(t, overrides = {}) {
  const saved = process.env;
  process.env = { ...saved };
  const settings = {
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_AUTH_PROJECT_ID: 'demo-claim',
    NEANDER_AUTH_FIRST_PUBLISHER_URL: origin + action,
    NEANDER_PUBLISHED_RUNTIME_URL: origin,
    NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: previewHelper,
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
    ...overrides,
  };
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => { process.env = saved; });

  const requestFirstPublisher = t.mock.fn(async () => Response.json({ email }));
  const requestPreviewOwner = t.mock.fn(async () => email);
  const mounted = t.mock.fn();
  const originalRequire = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json') {
      mounted(name);
      if (name === './publisher.cjs') return { requestFirstPublisher };
      if (name === previewHelper) return { requestPreviewOwner };
      throw new Error('Missing fixture adapter');
    }
    return originalRequire.call(this, name);
  });
  const directFetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ email }));
  return { requestFirstPublisher, requestPreviewOwner, directFetch, mounted };
}

test('shared publisher lookup delegates to the runtime adapter and requires the trusted HTTPS endpoint', async (t) => {
  const { requestFirstPublisher, requestPreviewOwner, directFetch } = publisherFixture(t);

  assert.equal(await publisherEmail(), email);

  for (const address of [
    'https://other.example.test' + action,
    origin + '/cloud/auth/account-link',
    origin + action + '?extra=1',
    'http://127.0.0.1:8042' + action,
  ]) {
    process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = address;
    await assert.rejects(publisherEmail, { status: 503 });
  }

  assert.equal(requestFirstPublisher.mock.callCount(), 1);
  assert.equal(requestPreviewOwner.mock.callCount(), 0);
  assert.equal(directFetch.mock.callCount(), 0);
});

test('published lookup rejects missing or unsupported modes before loading an adapter', async (t) => {
  const { mounted, directFetch } = publisherFixture(t);

  delete process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  await assert.rejects(publisherEmail, { status: 503 });
  for (const mode of ['', 'google-id-token']) {
    process.env.NEANDER_AUTH_CREDENTIAL_MODE = mode;
    await assert.rejects(publisherEmail, { status: 503 });
  }

  assert.equal(mounted.mock.callCount(), 0);
  assert.equal(directFetch.mock.callCount(), 0);
});

test('published lookup fails closed when its adapter or verified publisher is unavailable', async (t) => {
  const { requestFirstPublisher, requestPreviewOwner, directFetch } = publisherFixture(t);
  for (const reply of [
    async () => { throw new Error('Adapter unavailable'); },
    async () => new Response('Unavailable', { status: 503 }),
    async () => new Response('Invalid JSON'),
    async () => Response.json({ email: '' }),
  ]) {
    requestFirstPublisher.mock.mockImplementation(reply);
    await assert.rejects(publisherEmail, { status: 503 });
  }
  requestFirstPublisher.mock.mockImplementation(async () => new Response(null, { status: 409 }));
  await assert.rejects(publisherEmail, { status: 409 });
  assert.equal(requestPreviewOwner.mock.callCount(), 0);
  assert.equal(directFetch.mock.callCount(), 0);
});

test('managed Preview uses the mounted owner helper and requires a verified owner', async (t) => {
  const { requestFirstPublisher, requestPreviewOwner, directFetch } = publisherFixture(t, {
    NEANDER_AUTH_FIRST_PUBLISHER_URL: undefined,
    NEANDER_AUTH_CREDENTIAL_MODE: undefined,
    NEANDER_PUBLISHED_RUNTIME_URL: undefined,
  });

  assert.equal(await publisherEmail(), email);
  requestPreviewOwner.mock.mockImplementation(async () => null);
  await assert.rejects(publisherEmail, { status: 403 });
  requestPreviewOwner.mock.mockImplementation(async () => ' ');
  await assert.rejects(publisherEmail, { status: 503 });
  process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = '/runtime/missing.cjs';
  await assert.rejects(publisherEmail, { status: 503 });
  delete process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
  await assert.rejects(publisherEmail, { status: 503 });

  assert.equal(requestFirstPublisher.mock.callCount(), 0);
  assert.equal(directFetch.mock.callCount(), 0);
});

test('a demo Firebase emulator can use the loopback publisher fixture without credentials', async (t) => {
  const { requestFirstPublisher, requestPreviewOwner, directFetch } = publisherFixture(t, {
    NEANDER_AUTH_CREDENTIAL_MODE: undefined,
    NEANDER_AUTH_FIRST_PUBLISHER_URL: 'http://127.0.0.1:8042' + action,
  });

  assert.equal(await publisherEmail(), email);
  const [url, options] = directFetch.mock.calls[0].arguments;
  assert.equal(url.href, process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(new Headers(options.headers).has('authorization'), false);

  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  await assert.rejects(publisherEmail, { status: 503 });
  assert.equal(directFetch.mock.callCount(), 1);
  assert.equal(requestFirstPublisher.mock.callCount(), 0);
  assert.equal(requestPreviewOwner.mock.callCount(), 0);
});
