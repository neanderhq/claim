import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, convertMoney, formatMinor } from '../app/lib/money.ts';
import { nextReportStatus, canApproveReport } from '../app/lib/workflow.ts';

test('money parsing uses exact minor units and rejects excess precision', () => {
  assert.equal(parseMoney('12.34'), 1234);
  assert.equal(parseMoney('0.1'), 10);
  assert.throws(() => parseMoney('12.345'), /at most 2 decimal/);
  assert.equal(formatMinor(1234), '12.34');
});

test('foreign conversion freezes explicit rate and rounds half up', () => {
  assert.equal(convertMoney(1001, '1.2345'), 1236);
  assert.throws(() => convertMoney(100, ''), /conversion rate/);
});

test('report workflow blocks stale and self approval', () => {
  assert.equal(nextReportStatus('draft', 'submit'), 'submitted');
  assert.equal(nextReportStatus('submitted', 'manager_approve'), 'finance_review');
  assert.equal(nextReportStatus('finance_review', 'finance_approve'), 'approved');
  assert.equal(canApproveReport({ actorRole: 'manager', actorId: 'u1', ownerId: 'u1', status: 'submitted', assignedManagerId: 'u1', revisionVersion: 2, expectedVersion: 2 }), false);
  assert.equal(canApproveReport({ actorRole: 'manager', actorId: 'u2', ownerId: 'u1', status: 'submitted', assignedManagerId: 'u2', revisionVersion: 2, expectedVersion: 2 }), true);
  assert.equal(canApproveReport({ actorRole: 'manager', actorId: 'u2', ownerId: 'u1', status: 'submitted', assignedManagerId: 'u2', revisionVersion: 3, expectedVersion: 2 }), false);
});
