import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLineDraft, saveThenClear, writeLineDraft } from '../lib/line-draft-storage.ts';

class SessionStorageFixture {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
  removeItem(key) { this.values.delete(key); }
}

test('line draft remains after a 401, then clears after a successful save',async()=>{
  const storage=new SessionStorageFixture(),key='claim-line:company:report:new',draft={merchant:'Rail ticket',expenseDate:'2026-11-20',amount:'12.50',currency:'EUR',billable:true};
  writeLineDraft(storage,key,draft);
  const failed=await saveThenClear(async values=>{assert.deepEqual(values,draft);return false;},storage,key);
  assert.equal(failed,false);assert.deepEqual(readLineDraft(storage,key),draft);
  const saved=await saveThenClear(async values=>{assert.deepEqual(values,draft);return true;},storage,key);assert.equal(saved,true);assert.equal(readLineDraft(storage,key),null);
});
