import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMinor, convertMinor, lineTotal } from '../lib/money.ts';
import { canViewClaim, canExport } from '../lib/permissions.ts';
import { approvalAllowed, assertTransition } from '../lib/lifecycle.ts';
import { duplicateKey } from '../lib/duplicates.ts';
import { toCsv } from '../lib/csv.ts';
import { stageCompanyBackup } from '../server/claim-recovery.ts';
import { handle } from '../server/http.ts';

test('money uses exact minor units and half-even rounding', () => {
  assert.equal(parseMinor('10.005', 2), 1000n);
  assert.equal(lineTotal('2.5', '10.00'), 2500n);
  assert.equal(convertMinor(1000n, '0.845'), 845n);
});
test('permissions scope employee and manager records and export', () => {
  const claim = { employeeId: 'e1', managerId: 'm1', companyId: 'c1', status: 'submitted' };
  assert.equal(canViewClaim('employee', 'e1', claim), true);
  assert.equal(canViewClaim('employee', 'e2', claim), false);
  assert.equal(canViewClaim('manager', 'm1', claim), true);
  assert.equal(canExport('finance'), true);
  assert.equal(canExport('manager'), false);
});
test('lifecycle rejects invalid transitions and approval replay', () => {
  assert.doesNotThrow(() => assertTransition('draft', 'submitted'));
  assert.throws(() => assertTransition('draft', 'approved'), /Invalid claim transition/);
  assert.deepEqual(approvalAllowed('e1', 'e1', 1, 1), { ok: false, reason: 'Self-approval is not permitted' });
  assert.deepEqual(approvalAllowed('f1', 'e1', 1, 2), { ok: false, reason: 'Stale approval revision' });
});
test('duplicate key flags exact merchant/date/amount matches', () => {
  const a = { merchant: 'Rail Europe', date: '2026-11-22', amount: '184.20', receiptHash: 'abc' };
  assert.equal(duplicateKey(a), duplicateKey({ ...a, merchant: ' rail europe ' }));
  assert.notEqual(duplicateKey(a), duplicateKey({ ...a, amount: '184.21' }));
});
test('CSV escapes spreadsheet formulas and quotes', () => {
  const csv = toCsv([{ merchant: '=HYPERLINK("https://bad")', note: 'a,b' }]);
  assert.match(csv, /'=HYPERLINK/);
  assert.match(csv, /"a,b"/);
});

test('backup rejects an oversized projection before reading payload rows', async () => {
  const actor = { id: 'admin', company_id: 'company', user_id: 'user', role: 'admin' };
  const queries = [];
  const client = {
    async query(sql, params) {
      queries.push(sql);
      if (sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ') return {};
      if (sql.startsWith('SELECT id FROM memberships')) return { rowCount: 1 };
      assert.match(sql, /sum\(4 \* \(\(size::bigint \+ 2\) \/ 3\)\)/);
      assert.deepEqual(params, [actor.company_id]);
      return { rows: [{ bytes: String(64 * 1024 * 1024 + 4) }] };
    },
  };

  const response = await handle(async () => {
    await stageCompanyBackup(client, actor);
    assert.fail('An oversized backup was staged');
  });
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /Backup exceeds 64 MB/);
  assert.equal(queries.length, 3);
});
