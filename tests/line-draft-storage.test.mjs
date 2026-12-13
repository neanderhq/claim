import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLineDraft, restoreDraft, saveThenClear, writeLineDraft } from '../lib/line-draft-storage.ts';

class SessionStorageFixture {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
  removeItem(key) { this.values.delete(key); }
}
function formElements(){
  const fields={merchant:{type:'text',value:''},expenseDate:{type:'date',value:''},amount:{type:'text',value:''},currency:{type:'select-one',value:''},billable:{type:'checkbox',checked:false}};
  return {fields,elements:{namedItem(name){return fields[name]??null;}}};
}

test('line draft remains and refills fields after a 401, then clears after a successful save',async()=>{
  const storage=new SessionStorageFixture(),key='claim-line:company:report:new',draft={merchant:'Rail ticket',expenseDate:'2026-11-20',amount:'12.50',currency:'EUR',billable:true};
  writeLineDraft(storage,key,draft);
  const failedForm=formElements(),failed=await saveThenClear(async values=>{assert.deepEqual(values,draft);return false;},storage,key);
  assert.equal(failed,false);assert.deepEqual(readLineDraft(storage,key),draft);restoreDraft(failedForm.elements,readLineDraft(storage,key));assert.deepEqual(failedForm.fields,{merchant:{type:'text',value:'Rail ticket'},expenseDate:{type:'date',value:'2026-11-20'},amount:{type:'text',value:'12.50'},currency:{type:'select-one',value:'EUR'},billable:{type:'checkbox',checked:true}});
  const saved=await saveThenClear(async values=>{assert.deepEqual(values,draft);return true;},storage,key);assert.equal(saved,true);assert.equal(readLineDraft(storage,key),null);
});

test('a save acknowledgement preserves a newer expense draft',async()=>{
  const storage=new SessionStorageFixture(),key='claim-line:company:report:new';
  const submitted={merchant:'Rail ticket'},newer={merchant:'Rail ticket',notes:'Newer draft'};
  const acknowledgement=Promise.withResolvers();
  writeLineDraft(storage,key,submitted);
  const save=saveThenClear(values=>{
    assert.deepEqual(values,submitted);
    return acknowledgement.promise;
  },storage,key);
  writeLineDraft(storage,key,newer);
  acknowledgement.resolve(true);
  assert.equal(await save,true);
  assert.deepEqual(readLineDraft(storage,key),newer);
});
