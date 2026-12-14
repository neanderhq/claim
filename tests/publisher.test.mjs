import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publisherEmail } from '../server/publisher.ts';

test('the shared publisher pass requires the private mount and its configured HTTPS origin', async (t) => {
  const env = {
    ...process.env,
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_AUTH_PROJECT_ID: 'demo-claim',
    NEANDER_AUTH_FIRST_PUBLISHER_URL: 'https://runtime.example.test/cloud/auth/first-publisher',
    NEANDER_PUBLISHED_RUNTIME_URL: 'https://runtime.example.test',
    NEANDER_STARTING_KEY_FILE: '/tmp/unrelated-secret',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  };
  const saved = process.env;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ email: 'owner@example.test' }));
  try {
    process.env = env;
    await assert.rejects(publisherEmail, { status: 503 });

    env.NEANDER_STARTING_KEY_FILE = '/run/secrets/neander_starting_key';
    env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'https://other.example.test/cloud/auth/first-publisher';
    await assert.rejects(publisherEmail, { status: 503 });

    env.NEANDER_PUBLISHED_RUNTIME_URL = 'http://127.0.0.1:8042';
    env.NEANDER_AUTH_FIRST_PUBLISHER_URL = env.NEANDER_PUBLISHED_RUNTIME_URL + '/cloud/auth/first-publisher';
    await assert.rejects(publisherEmail, { status: 503 });

    assert.equal(fetch.mock.callCount(), 0);
  } finally {
    process.env = saved;
  }
});
