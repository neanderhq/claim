import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { appName, authTitles, errorTitle, notFoundTitle, pages, pageTitle } from '../lib/page-titles.ts';

const app = new URL('../app/', import.meta.url), read = file => readFileSync(new URL(file, app), 'utf8');
const files = readdirSync(app, { recursive: true }).map(String);
// "(app)" is a folder for the layout, not part of the address.
const address = file => '/' + file.split('/').slice(0, -1).filter(part => !part.startsWith('(')).join('/');

test('every page has a title of its own', () => {
  const found = files.filter(file => /(^|\/)page\.tsx$/.test(file));
  assert.ok(found.length >= 12);
  const titles = [];
  for (const file of found) {
    const source = read(file), path = address(file);
    if (/default function Page\(\) \{ redirect\(/.test(source)) continue;
    const expected = path in pages ? `pages['${path}']` : path.slice(1).includes('-') ? `authTitles['${path.slice(1)}']` : `authTitles.${path.slice(1)}`;
    const name = pages[path] ?? authTitles[path.slice(1)];
    assert.ok(name, `${file} has no title in lib/page-titles.ts`);
    assert.ok(source.match(/export const metadata = .*title:.*/)?.[0].includes(expected), `${file} does not set its title`);
    titles.push(name);
  }
  assert.equal(new Set(titles).size, titles.length, 'two pages share a title');
});

test('the tab says page title, dot, app name, and each name once', () => {
  assert.match(read('layout.tsx'), /template: `%s · \$\{appName\}`/);
  for (const name of [...Object.values(pages), ...Object.values(authTitles), notFoundTitle, errorTitle]) {
    assert.equal(pageTitle(name), `${name} · ${appName}`);
    assert.ok(!name.includes(appName) && name !== 'Workspace', name);
  }
  // The browser joins spaces; a title that differs from what it stores would be set again and again.
  assert.equal(pageTitle(' Rail  trip\nNovember '), `Rail trip November · ${appName}`);
});

test('pages for a wrong address and for errors have a title', () => {
  assert.match(read('not-found.tsx'), /metadata = \{ title:notFoundTitle \}/);
  assert.match(read('error.tsx'), /<PageTitle page=\{errorTitle\}\/>/);
  assert.match(read('global-error.tsx'), /<title>\{pageTitle\(errorTitle\)\}<\/title>/);
});

test('the open report, settings section or sign-in form names the tab', () => {
  assert.match(read('workspace.tsx'), /<PageTitle page=\{steps\[0\]\?\?label\}\/>/);
  assert.match(read('auth-screen.tsx'), /<PageTitle page=\{authTitles\[mode\]\}\/>/);
  assert.match(read('claims-ui.tsx'), /setTrail\(selected\?title\?\?'Report':null\)/);
  assert.match(read('settings-ui.tsx'), /setTrail\(label\)/);
});
