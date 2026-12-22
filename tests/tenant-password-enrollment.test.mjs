import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import test from 'node:test';
import { importTenantPasswordUser, TenantPasswordEnrollmentError, TenantPasswordEnrollmentNotStarted } from '../server/tenant-password-enrollment.ts';

const tenant = { projectId: 'fixture-project', tenantId: 'tenant-fixture' };
const enrollment = {
  uid: 'seeded-account', email: 'staff@example.test', displayName: 'Fixture Staff',
  password: 'disposable test password', emailVerified: true,
};

test('imports a salted password into the assigned tenant without replacing users', async (context) => {
  const send = context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://identitytoolkit.googleapis.com/v1/projects/fixture-project/tenants/tenant-fixture/accounts:batchCreate');
    assert.equal(options?.method, 'POST');
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer fixture-access-token');
    assert.equal(options?.redirect, 'error');
    assert.equal(typeof options?.body, 'string');
    const payload = JSON.parse(String(options?.body));
    assert.equal(payload.allowOverwrite, false);
    assert.equal(payload.sanityCheck, true);
    assert.equal(payload.hashAlgorithm, 'STANDARD_SCRYPT');
    assert.equal(payload.users.length, 1);
    const [user] = payload.users;
    assert.equal(user.localId, enrollment.uid);
    assert.equal(user.emailVerified, true);
    assert.equal(user.email, enrollment.email);
    assert.equal(user.displayName, enrollment.displayName);
    assert.ok(!String(options?.body).includes(enrollment.password));
    const salt = Buffer.from(user.salt, 'base64');
    assert.equal(salt.length, 16);
    const expectedHash = scryptSync(enrollment.password, salt, payload.dkLen, {
      N: payload.cpuMemCost, r: payload.blockSize, p: payload.parallelization, maxmem: 256 * 1024 * 1024,
    });
    assert.equal(user.passwordHash, expectedHash.toString('base64'));
    return Response.json({});
  });
  await importTenantPasswordUser(tenant, enrollment, async () => 'fixture-access-token');
  assert.equal(send.mock.callCount(), 1);
});

test('rejects a provider error in an HTTP 200 without exposing its body or repeating the write', async (context) => {
  const send = context.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: [{ index: 0, message: 'Private provider diagnostic' }] }));
  await assert.rejects(importTenantPasswordUser(tenant, enrollment, async () => 'fixture-access-token'),
    (error) => error instanceof TenantPasswordEnrollmentError && !(error instanceof TenantPasswordEnrollmentNotStarted) &&
      error.message === 'Managed password enrollment is unavailable.');
  assert.equal(send.mock.callCount(), 1);
});

test('an access-token failure leaves enrollment unstarted', async (context) => {
  const send = context.mock.method(globalThis, 'fetch', async () => assert.fail('Provider must not receive the request'));
  await assert.rejects(importTenantPasswordUser(tenant, enrollment, async () => {
    throw new Error('Fixture access token unavailable');
  }), TenantPasswordEnrollmentNotStarted);
  assert.equal(send.mock.callCount(), 0);
});

test('a lost provider response does not classify enrollment as unstarted', async (context) => {
  const send = context.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Fixture provider response lost');
  });
  await assert.rejects(importTenantPasswordUser(tenant, enrollment, async () => 'fixture-access-token'),
    (error) => error instanceof TenantPasswordEnrollmentError && !(error instanceof TenantPasswordEnrollmentNotStarted));
  assert.equal(send.mock.callCount(), 1);
});
