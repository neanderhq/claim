import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import { publisherEmail } from '../server/publisher.ts';

test('shared publisher lookup delegates to the runtime adapter and rejects other origins', async (t) => {
  const env = {
    ...process.env,
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_AUTH_PROJECT_ID: 'demo-claim',
    NEANDER_AUTH_FIRST_PUBLISHER_URL: 'https://runtime.example.test/cloud/auth/first-publisher',
    NEANDER_PUBLISHED_RUNTIME_URL: 'https://runtime.example.test',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  };
  const saved = process.env;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ email: 'owner@example.test' }));
  const requestFirstPublisher = t.mock.fn(async () => Response.json({ email: 'owner@example.test' }));
  const originalRequire = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json' && name === './publisher.cjs') {
      return { requestFirstPublisher };
    }
    return originalRequire.call(this, name);
  });
  try {
    process.env = env;
    assert.equal(await publisherEmail(), 'owner@example.test');

    env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'https://other.example.test/cloud/auth/first-publisher';
    await assert.rejects(publisherEmail, { status: 503 });

    env.NEANDER_PUBLISHED_RUNTIME_URL = 'http://127.0.0.1:8042';
    env.NEANDER_AUTH_FIRST_PUBLISHER_URL = env.NEANDER_PUBLISHED_RUNTIME_URL + '/cloud/auth/first-publisher';
    await assert.rejects(publisherEmail, { status: 503 });

    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(requestFirstPublisher.mock.callCount(), 1);
  } finally {
    process.env = saved;
  }
});
