import assert from 'node:assert/strict';
import test from 'node:test';
import { storedDay } from '../lib/stored-day.ts';

test('a stored expense day is always a plain date', () => {
  assert.equal(storedDay('2026-12-22'), '2026-12-22');
  // Midnight on 27 November, written east of, at and west of universal time.
  for (const moment of ['2026-11-26T18:30:00.000Z', '2026-11-27T00:00:00.000Z', '2026-11-27T08:00:00.000Z']) assert.equal(storedDay(moment), '2026-11-27');
  assert.equal(storedDay(new Date('2026-11-26T18:30:00.000Z')), '2026-11-27');
  assert.equal(storedDay(null), '');
});
