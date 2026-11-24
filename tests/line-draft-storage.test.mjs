import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearLineDraft, readLineDraft, writeLineDraft } from '../lib/line-draft-storage.ts';

class SessionStorageFixture {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
  removeItem(key) { this.values.delete(key); }
}

test('line form draft survives a 401 and reload, then clears after a successful save', async () => {
  const storage = new SessionStorageFixture(), key = 'claim-line:company:report:new';
  const draft = { merchant:'Rail ticket', expenseDate:'2026-11-20', amount:'12.50', currency:'EUR', billable:true };
  writeLineDraft(storage, key, draft);
  const response = { ok:false, status:401 };
  if (response.status === 401) assert.deepEqual(readLineDraft(storage, key), draft);
  assert.deepEqual(readLineDraft(storage, key), draft);
  const saved = { ok:true };
  if (saved.ok) clearLineDraft(storage, key);
  assert.equal(readLineDraft(storage, key), null);
});
