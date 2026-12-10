import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { parseMinor, convertMinor, lineTotal } from '../lib/money.ts';
import { canViewClaim, canExport } from '../lib/permissions.ts';
import { approvalAllowed, assertTransition } from '../lib/lifecycle.ts';
import { duplicateKey } from '../lib/duplicates.ts';
import { toCsv } from '../lib/csv.ts';
import { restoreCompanyBackup, stageCompanyBackup, streamCompanyBackup } from '../server/claim-recovery.ts';
import { currentDecisionIds } from '../server/claims.ts';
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

const recoveryActor = { id: 'admin', company_id: 'company', user_id: 'user', role: 'admin' };

test('backup stops exception evidence reads after cancellation even when the active query returns', async () => {
  const controller = new AbortController();
  const observed = [];
  const client = {
    async query(sql) {
      observed.push(sql);
      if (sql.includes('SELECT * FROM expense_lines WHERE')) return { rows: [{ id:'expense', original_minor:null, company_minor:null }] };
      if (sql.includes('FROM receipts r')) return { rows: [] };
      if (sql.includes('FROM company_policy')) {
        controller.abort();
        return { rows: [{ receipt_threshold_minor:0, version:1 }] };
      }
      assert.fail('Exception evidence read continued after the backup was cancelled');
    },
  };
  await assert.rejects(currentDecisionIds(client,recoveryActor,{id:'report',owner_id:'owner'},controller.signal),{name:'AbortError'});
  assert.equal(observed.length,3);
});

test('backup rejects oversized metadata without fetching its payload or binary files', async () => {
  const budget = 64 * 1024 * 1024;
  const projectedBinaryBytes = budget - 1024;
  let cursorTable;
  let companyReadLimit;
  let rejectedRowSent = false;
  const company = { name: 'Example', currency: 'USD' };
  const stagedRows = {
    expense_reports: [{ id: 'report', owner_id: recoveryActor.id }],
    expense_exception_decisions: [{ id: 'decision', line_id: 'line' }],
  };
  const client = {
    async query(sql, params) {
      assert.equal(rejectedRowSent, false, 'No queries should follow the oversized-row marker');
      if (sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ' || sql === 'CLOSE backup_rows') return {};
      if (sql.startsWith('SELECT id FROM memberships')) return { rowCount: 1 };
      if (sql.includes('AS bytes')) return { rows: [{ bytes: String(projectedBinaryBytes) }] };
      if (sql.includes('FROM companies')) {
        assert.match(sql, /CASE WHEN octet_length\(.*\) <= \$2 THEN to_jsonb\(t\) END AS row/);
        assert.equal(params[0], recoveryActor.company_id);
        companyReadLimit=params[1];
        assert.ok(companyReadLimit>128*1024&&companyReadLimit<129*1024);
        return { rows: [{ row: company }] };
      }
      if (sql.startsWith('DECLARE backup_rows')) {
        cursorTable = sql.match(/FROM "([a-z_]+)" WHERE/)[1];
        assert.match(sql, /CASE WHEN octet_length\(.*\) <= \$2 THEN /);
        assert.doesNotMatch(sql, /ROWS UNBOUNDED PRECEDING/);
        assert.equal(params[0], recoveryActor.company_id);
        assert.equal(params[1], 128 * 1024);
        return {};
      }
      if (sql.includes('AND ctid=$2::tid')) {
        assert.match(sql, /CASE WHEN octet_length\(.*\) <= \$3 THEN to_jsonb\(t\) END AS row/);
        assert.deepEqual(params.slice(0,2), [recoveryActor.company_id, '(0,1)']);
        assert.ok(params[2]>=128*1024&&params[2]<companyReadLimit);
        rejectedRowSent = true;
        return { rows: [{ row: null }] };
      }
      assert.equal(sql, 'FETCH FORWARD 32 FROM backup_rows');
      if (cursorTable !== 'report_revisions') {
        return { rows: (stagedRows[cursorTable] ?? []).splice(0, 32).map(row => ({ row })) };
      }
      return { rows: [{ row: null, tuple: '(0,1)' }] };
    },
  };

  const response = await handle(async () => {
    await stageCompanyBackup(client, recoveryActor);
    assert.fail('An oversized backup was staged');
  });
  assert.equal(response.status, 413);
  assert.equal(rejectedRowSent, true);
});

test('an idle backup stream discards staged chunks and releases its slot once', { timeout: 2000 }, async () => {
  const abort = new AbortController();
  const staged = ['first', 'second', 'third'];
  let releases = 0;
  let onRelease;
  const released = new Promise(resolve => { onRelease = resolve; });
  const body = streamCompanyBackup(staged, abort.signal, () => {
    releases++;
    onRelease();
  }, 20);

  await released;
  assert.equal(staged.length, 0);
  await assert.rejects(body.getReader().read(), /Company backup download timed out/);
  abort.abort();
  assert.equal(releases, 1);
});

test('a backup streams bounded pieces while preserving base64 and Unicode bytes', async () => {
  const content='x'.repeat(64*1024-1)+'☕😀'+Buffer.alloc(10_000_000,14).toString('base64');
  let released=0;
  const stream=streamCompanyBackup([content],new AbortController().signal,()=>released++);
  const hash=createHash('sha256');
  let pieces=0;
  for await(const chunk of stream){
    assert.ok(chunk.length<=3*64*1024);
    hash.update(chunk);
    pieces++;
  }
  assert.ok(pieces>100);
  assert.equal(hash.digest('hex'),createHash('sha256').update(content).digest('hex'));
  assert.equal(released,1);
});

test('a streamed backup restores receipt, CSV and PDF bytes through checksum verification', async t => {
  const previousKey = process.env.BACKUP_SIGNING_KEY;
  process.env.BACKUP_SIGNING_KEY = 'test-only'.repeat(4);
  t.after(() => {
    if (previousKey === undefined) delete process.env.BACKUP_SIGNING_KEY;
    else process.env.BACKUP_SIGNING_KEY = previousKey;
  });

  const a = recoveryActor;
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  const receipt = Buffer.from([0, 1, 2, 255]);
  const csv = Buffer.from('name,amount\nExample,42\n');
  const pdf = Buffer.from('%PDF-fixture');
  const company = { id: a.company_id, name: 'Example "Café"', currency: 'USD' };
  const rowsByTable = {
    memberships: [{ id: a.id, company_id: a.company_id, user_id: a.user_id, role: a.role, active: true }],
    receipts: [{ id: 'receipt', company_id: a.company_id, size: receipt.length, sha256: sha256(receipt) }],
    export_batches: [{ id: 'batch', company_id: a.company_id, report_revision_ids: [], csv_sha256: sha256(csv), pdf_sha256: sha256(pdf) }],
  };
  const stagedReads = [];
  let cursorRows;
  const backupClient = {
    async query(sql, values) {
      if (sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ' || sql === 'CLOSE backup_rows') return {};
      if (sql.startsWith('SELECT id FROM memberships')) return { rowCount: 1 };
      if (sql.includes('AS bytes')) {
        const bytes = [receipt, csv, pdf].reduce((total, file) => total + file.toString('base64').length, 0);
        return { rows: [{ bytes: String(bytes) }] };
      }
      if (sql.includes('FROM companies')) return { rows: [{ row: company }] };
      if (sql.startsWith('DECLARE backup_rows')) {
        const table = sql.match(/FROM "([a-z_]+)" WHERE/)[1];
        cursorRows = [...(rowsByTable[table] ?? [])];
        return {};
      }
      if (sql === 'FETCH FORWARD 32 FROM backup_rows') return { rows: cursorRows.splice(0, 32).map(row => ({ row })) };
      if (sql.startsWith('SELECT csv_bytes,pdf_bytes FROM export_batches')) {
        stagedReads.push('export');
        return { rows: [{ csv_bytes: csv, pdf_bytes: pdf }] };
      }
      if (sql.startsWith('SELECT id,original FROM receipts')) {
        assert.deepEqual(values, [a.company_id, ['receipt']]);
        stagedReads.push('receipt');
        return { rows: [{ id: 'receipt', original: receipt }] };
      }
      assert.match(sql, /^INSERT INTO foundation_audit/);
      return {};
    },
  };
  const staged = await stageCompanyBackup(backupClient, a);
  assert.deepEqual(stagedReads, ['export', 'receipt']);
  let releases = 0;
  const body = streamCompanyBackup(staged, new AbortController().signal, () => { releases++; });
  const raw = await new Response(body).text();
  assert.equal(releases, 1);

  const inserted = {};
  const decodeBytea = value => {
    assert.ok(value.startsWith('\\x'));
    return Buffer.from(value.slice(2), 'hex');
  };
  const restoreClient = {
    async query(sql, params) {
      if (sql.startsWith('SELECT id FROM memberships WHERE id=')) return { rowCount: 1 };
      if (sql.startsWith('SELECT name,currency FROM companies')) return { rows: [company] };
      if (sql.startsWith('SELECT user_id FROM memberships')) return { rows: rowsByTable.memberships };
      if (sql.startsWith('SELECT column_name FROM information_schema.columns')) {
        const [table] = params;
        const binaryColumns = table === 'receipts' ? ['original'] : table === 'export_batches' ? ['csv_bytes', 'pdf_bytes'] : [];
        return { rows: [...Object.keys(rowsByTable[table][0]), ...binaryColumns].map(column_name => ({ column_name })) };
      }
      const insert = sql.match(/^INSERT INTO "([a-z_]+)"/);
      if (insert) {
        inserted[insert[1]] = JSON.parse(params[0]);
        return {};
      }
      if (sql.startsWith('SELECT csv_bytes,pdf_bytes,csv_sha256,pdf_sha256 FROM export_batches')) {
        const row = inserted.export_batches;
        return { rows: [{ ...row, csv_bytes: decodeBytea(row.csv_bytes), pdf_bytes: decodeBytea(row.pdf_bytes) }] };
      }
      if (sql.startsWith('SELECT original,sha256,size FROM receipts')) {
        const row = inserted.receipts;
        return { rows: [{ ...row, original: decodeBytea(row.original) }] };
      }
      const count = sql.match(/^SELECT count\(\*\)::int AS n FROM "([a-z_]+)"/);
      if (count) return { rows: [{ n: Number(Boolean(inserted[count[1]])) }] };
      if (sql.startsWith('SELECT COALESCE(sum(company_minor)')) return { rows: [{ total: '0' }] };
      if (sql.startsWith('SELECT id FROM memberships WHERE company_id=')) return { rows: [inserted.memberships] };
      if (sql.startsWith('SELECT * FROM expense_reports')) return { rows: [] };
      assert.match(sql, /^(INSERT INTO (companies|foundation_audit)|UPDATE receipt_jobs)/);
      return {};
    },
  };

  const response = await restoreCompanyBackup(a, raw, work => work(restoreClient));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.restored, true);
  assert.equal(result.receiptSha256Verified, 1);
  assert.equal(result.counts.export_batches, 1);
  assert.deepEqual(decodeBytea(inserted.receipts.original), receipt);
  assert.deepEqual(decodeBytea(inserted.export_batches.csv_bytes), csv);
  assert.deepEqual(decodeBytea(inserted.export_batches.pdf_bytes), pdf);
});
