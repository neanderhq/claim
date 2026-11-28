import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const claims = await readFile(new URL('../app/claims-ui.tsx', import.meta.url), 'utf8');
const foundation = await readFile(new URL('../app/foundation-ui.tsx', import.meta.url), 'utf8');

test('claims waits for session resolution before showing the signed-out message', () => {
  assert.match(claims, /!state\.loaded\?<p>Loading your workspace…<\/p>:!state\.user\?<p><Link href="\/sign-in">Sign in<\/Link> to open reports\.<\/p>/);
  assert.match(foundation, /!state\.loaded\?<p>Loading your workspace…<\/p>:!state\.user\?<p><Link href="\/sign-in">Sign in<\/Link> to manage your company\.<\/p>/);
  assert.match(foundation, /!state\.loaded\?<p>Loading your workspace…<\/p>:state\.user\?<><section className="claim-card"><h2>\{state\.user\.name\}/);
  assert.match(foundation, /Sign in<\/Link> to view your account\./);
});

test('sign-up goes to the workspace and keeps the verification callback', () => {
  assert.match(foundation, /callbackURL:window\.location\.origin\+'\/account' \}\); router\.push\(nextPath \|\| '\/'\);/);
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
