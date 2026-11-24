import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

function sqlFiles(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(prefix, entry.name);
    return entry.isDirectory() ? sqlFiles(path.join(directory, entry.name), relative) : entry.name.endsWith('.sql') ? [relative] : [];
  }).sort();
}

test('Drizzle schema matches generated migrations without new SQL', () => {
  const root = process.cwd();
  const temporary = mkdtempSync(path.join(root, '.schema-parity-'));
  const output = path.join(temporary, 'generated');
  try {
    cpSync(path.join(root, 'db/generated'), output, { recursive: true });
    const before = sqlFiles(output);
    const generated = spawnSync('pnpm', ['exec', 'drizzle-kit', 'generate', '--schema', 'db/schema.ts', '--dialect', 'postgresql', '--out', path.relative(root, output), '--name', 'schema-parity-check'], { cwd: root, encoding: 'utf8', timeout: 900_000 });
    assert.equal(generated.status, 0, `${generated.stdout}\n${generated.stderr}`);
    assert.deepEqual(sqlFiles(output), before, 'Drizzle generated SQL; db/schema.ts has drifted from the committed migrations.');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
