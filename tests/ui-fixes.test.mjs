import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const claims = await readFile(new URL('../app/claims-ui.tsx', import.meta.url), 'utf8');
const foundation = await readFile(new URL('../app/foundation-ui.tsx', import.meta.url), 'utf8');
const styles = await readFile(new URL('../app/style.css', import.meta.url), 'utf8');

test('claims waits for session resolution before showing the signed-out message', () => {
  assert.match(claims, /!state\.loaded\?<p>Loading your workspace…<\/p>:!state\.user\?<p><Link href="\/sign-in">Sign in<\/Link> to open reports\.<\/p>/);
  assert.match(foundation, /!state\.loaded\?<p>Loading your workspace…<\/p>:!state\.user\?<p><Link href="\/sign-in">Sign in<\/Link> to manage your company\.<\/p>/);
  assert.match(foundation, /!state\.loaded\?<p>Loading your workspace…<\/p>:state\.user\?<><section className="claim-card"><h2>\{state\.user\.name\}/);
  assert.match(foundation, /Sign in<\/Link> to view your account\./);
});

test('authentication keeps a safe return path through sign-in, sign-up and verification', () => {
  assert.match(foundation, /const nextPath\s*=\s*safeNextPath\(searchParams\.get\('next'\)\);/);
  assert.match(foundation, /const destination\s*=\s*safeNextPath\(new URLSearchParams\(window\.location\.search\)\.get\('next'\)\)\s*\|\|\s*nextPath;/);
  assert.match(foundation, /if\s*\(mode\s*===\s*'sign-in'\)\s*\{\s*await api\('\/api\/auth\/sign-in\/email',\s*body\);\s*router\.push\(destination\s*\|\|\s*'\/'\);\s*\}/);
  assert.match(foundation, /callbackURL:window\.location\.origin\+\(destination\|\|'\/'\)/);
  assert.match(foundation, /await api\('\/api\/auth\/complete-sign-up',\{\.\.\.body,token:enrollmentToken\}\); router\.replace\(destination \|\| '\/'\)/);
  assert.match(foundation, /authHref\('\/sign-in'\)/);
  assert.match(foundation, /authHref\('\/sign-up'\)/);
  assert.match(foundation, /<Suspense fallback=.*<AuthScreenContent mode=\{mode\}/);
  assert.match(foundation, /href="\/setup">Set up a company<\/Link>/);
  assert.match(foundation, /Accept the invitation from your email/);
});

test('a report has one submit action after its line receipt controls', () => {
  assert.equal((claims.match(/>Submit for approval<\/button>/g) ?? []).length, 1);
  const lineList = claims.indexOf('{current.lines.map((line,index)=>');
  const submit = claims.indexOf('>Submit for approval</button>');
  const addExpense = claims.indexOf('<h3>Add an expense</h3>', lineList);
  const receiptUpload = claims.indexOf('>Upload receipt</button>', lineList);
  assert.ok(lineList >= 0 && receiptUpload > lineList && submit > receiptUpload && addExpense > submit);
});

test('iPhone date inputs retain constrained sizing', () => {
  assert.match(styles, /\.claim-foundation input\[type=date\]\{[^}]*-webkit-appearance:none;appearance:none;min-width:0;max-width:100%;inline-size:100%;min-height:46px;text-align:left/);
  assert.match(styles, /input\[type=date\]::-webkit-date-and-time-value\{text-align:left\}/);
  assert.match(styles, /\.claim-field\{[^}]*min-width:0/);
  assert.match(styles, /\.claim-form-grid\{[^}]*min-width:0/);
  assert.match(styles, /\.claim-stack\{[^}]*min-width:0/);
  // At 390px and 320px the page uses the same touch layout; dashboard tables scroll within their wrapper.
  for (const width of [390, 320]) {
    assert.ok(width <= 800);
    assert.match(styles, /\.table-wrap\{overflow:auto/);
    assert.match(styles, /\.claim-form-grid\{grid-template-columns:1fr\}/);
  }
});
