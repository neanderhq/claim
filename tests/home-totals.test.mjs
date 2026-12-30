import assert from 'node:assert/strict';
import test from 'node:test';
import { homeSteps } from '../lib/home-totals.ts';

const row = (state, currency, count, total_minor, incomplete = false) => ({ state, currency, count, total_minor, incomplete });

test('each step adds its statuses, and never one currency to another', () => {
  const { currency, steps } = homeSteps([row('submitted', 'EUR', 1, '100'), row('manager_review', 'EUR', 2, '250', true), row('finance_review', 'USD', 4, '900'), row('exported', 'EUR', 9, '99999')], 'EUR');
  assert.equal(currency, 'EUR');
  assert.deepEqual(steps.map(step => step.count), [0, 0, 7, 0]);
  assert.deepEqual(steps[2].amounts, [{ currency: 'EUR', minor: 350n, count: 3, incomplete: true }, { currency: 'USD', minor: 900n, count: 4, incomplete: false }]);
});

test('the company currency leads, or the one with the most reports', () => {
  assert.equal(homeSteps([row('draft', 'USD', 9, '1'), row('approved', 'EUR', 1, '1')], 'EUR').currency, 'EUR');
  assert.equal(homeSteps([row('draft', 'USD', 2, '1'), row('approved', 'GBP', 1, '1')], 'EUR').currency, 'USD');
  assert.equal(homeSteps([], 'EUR').currency, 'EUR');
});

test('sums stay exact beyond what a plain number can hold', () => {
  assert.equal(homeSteps([row('submitted', 'EUR', 1, '9007199254740993'), row('manager_review', 'EUR', 1, '2')], 'EUR').steps[2].amounts[0].minor, 9007199254740995n);
});
