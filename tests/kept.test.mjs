import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forgetAll, keep, recall, warm } from '../app/kept.ts';

test('a page seen before is there at once, and nothing stays after sign-out', async () => {
  keep('a:list', 1);
  assert.equal(recall('a:list'), 1);
  let answer;
  const late = warm('a:report', () => new Promise(resolve => { answer = resolve; }));
  forgetAll();
  answer(2);
  await late;
  assert.equal(recall('a:list'), undefined);
  assert.equal(recall('a:report'), undefined, 'an answer that arrives after sign-out is dropped');
});

test('loading ahead asks once, never replaces what is shown and stays silent', async () => {
  forgetAll();
  let asked = 0;
  const read = async () => { asked++; return 'ahead'; };
  await Promise.all([warm('k', read), warm('k', read)]);
  await warm('k', read);
  assert.equal(asked, 1);
  assert.equal(recall('k'), 'ahead');
  await warm('bad', async () => { throw new Error('offline'); });
  assert.equal(recall('bad'), undefined);
});
