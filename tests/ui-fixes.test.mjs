import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const [workspace, auth, home, claims, detail, drawer, styles, layout, fileField] = await Promise.all(
  ['app/workspace.tsx', 'app/auth-screen.tsx', 'app/home.tsx', 'app/claims-ui.tsx', 'app/report-detail.tsx', 'app/expense-drawer.tsx', 'app/claim.css', 'app/layout.tsx', 'app/file-field.tsx'].map(read));

test('the workspace waits for the session before it shows the sign-in form', () => {
  const loading = workspace.indexOf('if(!loaded)return <AppLoader'), signedOut = workspace.indexOf('if(!user)return <AuthScreen mode="sign-in"');
  assert.ok(loading > 0 && signedOut > loading);
  // A link to one report keeps its address through sign-in.
  assert.match(workspace, /loaded&&!user&&id\)router\.replace\(`\/sign-in\?\$\{new URLSearchParams\(\{next:/);
});

test('authentication keeps a safe return path through sign-in, sign-up and verification', () => {
  assert.match(auth, /const nextPath\s*=\s*safeNextPath\(searchParams\.get\('next'\)\);/);
  assert.match(auth, /const destination\s*=\s*safeNextPath\(new URLSearchParams\(window\.location\.search\)\.get\('next'\)\)\s*\|\|\s*nextPath;/);
  assert.match(auth, /mode==='sign-in'\) \{ await api\('\/api\/auth\/sign-in\/email',body\); if\(onSignedIn\)await onSignedIn\(\); else router\.push\(destination \|\| '\/'\); \}/);
  assert.match(auth, /callbackURL:window\.location\.origin\+\(destination\|\|'\/'\)/);
  assert.match(auth, /await api\('\/api\/auth\/complete-sign-up',\{\.\.\.body,token:enrollmentToken\}\); router\.replace\(destination \|\| '\/'\)/);
  assert.match(auth, /authHref\('\/sign-in'\)/);
  assert.match(auth, /authHref\('\/sign-up'\)/);
  assert.match(auth, /<Suspense fallback=.*<AuthScreenContent/);
  assert.match(home, /href="\/setup">Set up a company<\/Link>/);
  assert.match(home, /Accept the invitation from your email/);
});

test('a report has one submit action, and receipts belong to their expense', () => {
  assert.equal((detail.match(/>Submit for approval<\/Button>/g) ?? []).length, 1);
  assert.match(drawer, /<FileField label="Add a receipt"/);
  assert.doesNotMatch(claims + detail + drawer, /window\.(prompt|confirm)/);
});

test('forms never put their values in the address before the page is ready', () => {
  for (const source of [auth, detail, drawer])
    for (const form of source.match(/<form\b[^>]*/g) ?? []) assert.match(form, /method="post"/);
});

test('forms use the shared list and calendar, never the browser\'s own', () => {
  for (const source of readdirSync('app').filter(name => name.endsWith('.tsx')).map(name => readFileSync(`app/${name}`, 'utf8')))
    assert.doesNotMatch(source, /<select\b|type="(date|month|time|datetime-local|week)"/);
  assert.match(styles, /\.claim-form \{[^}]*min-width: 0/);
});

test('files use the house field, never the bare browser control', () => {
  for (const name of readdirSync('app').filter(name => name.endsWith('.tsx') && name !== 'file-field.tsx'))
    // The logo row opens its hidden field from a button of its own.
    if (name === 'logo-field.tsx') assert.match(readFileSync(`app/${name}`, 'utf8'), /type="file"[^>]+className="sr-only"/);
    else assert.doesNotMatch(readFileSync(`app/${name}`, 'utf8'), /type="file"/);
});

test('moves inside the app never load a new document', () => {
  for (const source of readdirSync('app').filter(name => name.endsWith('.tsx')).map(name => readFileSync(`app/${name}`, 'utf8')))
    assert.doesNotMatch(source, /location\.(assign|replace|reload)|location\.href\s*=|<a href="\//);
});

test('the shared look is the last stylesheet', () => {
  const sheets = [...layout.matchAll(/import "([^"]+\.css)"/g)].map(match => match[1]);
  assert.equal(sheets.at(-1), '../components/house/standard.css');
});

test('an exchange rate belongs to one foreign currency', () => {
  assert.match(drawer, /\{foreign&&<div key=\{currency\}/);
});

test('the expense drawer keeps its frame and its buttons free', () => {
  // Hidden file controls belong to their field, or they stretch the drawer. A message has its own room above the footer.
  assert.match(fileField, /data-file-field="" className=\{cn\('relative /);
  assert.match(drawer, /\{feedback\}\s*<footer/);
});

test('the upload bar is as thick as every other bar and keeps its place', () => {
  assert.match(fileField, /\{sending&&<span role="progressbar"[^\n]*data-progress-track=""[^\n]*\bh-2\b[^\n]*!moving&&'invisible'/);
  assert.match(fileField, /data-progress-fill="neutral"/);
});

test('a press beside a drawer closes it, but never over unsaved text, a running save or an open menu', async () => {
  const [windows, shell, settings] = await Promise.all(['components/ui/dialog.tsx', 'components/house/app-shell.tsx', 'app/settings-ui.tsx'].map(read));
  assert.match(drawer, /onOpenChange=\{next=>\{if\(!next\)leave\(\);\}\}><DialogContent drawer>/);
  assert.match(drawer, /function leave\(\) \{\s*if\(working\)return;[\s\S]{0,420}setAsking\(true\);\s*else close\(\);/);
  for (const source of [windows, shell]) assert.match(source, /onPointerDownOutside=\{event => \{ if \(popup\.current\) event\.preventDefault\(\) \}\}/);
  assert.match(settings, /if\(!next&&!busy\)window\.history\.replaceState\(null,'',teamAddress\(\)\)/);
});
