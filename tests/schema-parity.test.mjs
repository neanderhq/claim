import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

function sqlFiles(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(prefix, entry.name);
    return entry.isDirectory() ? sqlFiles(path.join(directory, entry.name), relative) : entry.name.endsWith('.sql') ? [relative] : [];
  }).sort();
}

test('existing generated migration SQL keeps its original checksums', () => {
  const root = process.cwd();
  const expected = {
    '0000_lame_wild_child.sql': '179920605a4f9c3917f4b8be8293241a29f4f605b1d0fd53e45b2fec831baf44',
    '0001_old_zarek.sql': '9b5399a751ea009284956539eebd28654126bb1e7ec0ee8b422e79303246dba0',
    '0002_claims_receipts.sql': 'cbed2efcb2c835db32a288b9910cd607793ecd02a60df4eefa1bfcd829f17de9',
    '0003_ocr_locale.sql': 'de68008705d31899b4c23ca6c3bc7d5c3fe2b7ca479933dd9c0b027bb626c422',
    '0004_batch_b_precision.sql': 'd9d0b5d3997f66ffe5528f8607dae55957bedd542d7d56c78fea8f1f9c46464b',
    '0005_report_workflow_export.sql': '6fa1665c82b4e6994e3311f332176974bf78409ba133a3ea306d1b118c6ee66b',
    '0006_claim_operations.sql': '53a5f7a87290abef521024cc1f1cad7d4ef19e231f61ae278e3072a46f915628',
    '0007_claim_defect_fixes.sql': 'ef727155a0ff1bcf01a2cc8c5b40704c141c2ebe015ad5c38797406bbd6561c0',
    '0008_restored_copies.sql': '2672392342d88381e62016154590e7d341971a8eddceaa70fb70ab20d9da4229',
    '0009_comment_history.sql': '6d799b667374ddc70582d99da3483a0d6781b41ca36d8025f292bb0d7bb556c1',
  };
  for (const [name, hash] of Object.entries(expected)) {
    assert.equal(createHash('sha256').update(readFileSync(path.join(root, 'drizzle', name))).digest('hex'), hash, `${name} checksum changed`);
  }
});

test('Drizzle schema matches generated migrations without new SQL', () => {
  const root = process.cwd();
  const temporary = mkdtempSync(path.join(root, '.schema-parity-'));
  const output = path.join(temporary, 'generated');
  try {
    cpSync(path.join(root, 'drizzle'), output, { recursive: true });
    const before = sqlFiles(output);
    const generated = spawnSync('pnpm', ['exec', 'drizzle-kit', 'generate', '--schema', 'db/schema.ts', '--dialect', 'postgresql', '--out', path.relative(root, output), '--name', 'schema-parity-check'], { cwd: root, encoding: 'utf8', timeout: 900_000 });
    assert.equal(generated.status, 0, `${generated.stdout}\n${generated.stderr}`);
    assert.deepEqual(sqlFiles(output), before, 'Drizzle generated SQL; db/schema.ts has drifted from the committed migrations.');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
