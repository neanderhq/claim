import assert from 'node:assert/strict';
import test from 'node:test';
import { safeNextPath } from '../app/next-path.ts';

test('next paths allow same-origin relative paths and reject unsafe URL forms', () => {
  assert.equal(safeNextPath('/invitation?token=abc%2B123'), '/invitation?token=abc%2B123');
  assert.equal(safeNextPath('/claims?status=pending#recent'), '/claims?status=pending#recent');
  assert.equal(safeNextPath('/account/../claims?status=pending#recent'), '/claims?status=pending#recent');
  for (const value of [
    'https://evil.example/path',
    '//evil.example/path',
    '/account/..//claim.invalid',
    '/\\\\evil.example/path',
    '/path\\\\evil.example',
    'javascript:alert(1)',
    '/bad%2',
    '/bad\npath',
  ]) assert.equal(safeNextPath(value), null, `${value} should be rejected`);
});
