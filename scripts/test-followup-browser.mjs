import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const port = 3217;
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], { stdio: 'ignore', env: process.env });
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 90; attempt++) {
    try { const response = await fetch(origin); if (response.ok) { ready = true; break; } } catch {}
    await delay(1000);
  }
  assert.ok(ready, 'Next development server did not start');
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  let signedIn = false;
  let submittedCallback = '';
  await page.route('**/api/me', route => route.fulfill(signedIn
    ? { json: { user: { name: 'Test Member', email: 'member@example.test', emailVerified: true }, companies: [{ company_id: 'company-a', name: 'Company A', currency: 'EUR', role: 'employee' }] } }
    : { status: 401, json: { error: 'Not signed in' } }));
  await page.route('**/api/auth/sign-up/email', async route => {
    submittedCallback = (await route.request().postDataJSON()).callbackURL;
    signedIn = true;
    await route.fulfill({ json: { user: { id: 'user-a' } } });
  });
  await page.route('**/api/auth/sign-in/email', async route => {
    signedIn = true;
    await route.fulfill({ json: { user: { id: 'user-a' } } });
  });
  await page.route('**/api/claims**', route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('id')) {
      if (url.searchParams.get('id') === 'report-visible') return route.fulfill({ json: { report: { id: 'report-visible', title: 'Visible email report', owner_id: 'user-a', currency: 'EUR', version: 1, revision: 1, state: 'draft', due_date: null }, lines: [], receipts: [], comments: [], approvals: [], exceptions: [], totalMinor: '0', totalIncomplete: false, isOwner: true, canEdit: false, canOverride: false, canDecide: false, canStartReview: false, canExport: false, canCorrect: false, canArchive: false, canRestore: false } });
      return route.fulfill({ status: 404, json: { error: 'Report not found.' } });
    }
    return route.fulfill({ json: { reports: [], categories: [], costCenters: [], company: { currency: 'EUR', name: 'Company A' }, count: 0, pages: 1, waitingForMeCount: 0, statusTotals: [] } });
  });

  const token = 'invite-browser-token';
  await page.goto(`${origin}/invitation?token=${token}`);
  await page.getByRole('link', { name: 'Create account' }).click();
  await page.waitForURL(url => url.pathname === '/sign-up' && url.searchParams.get('next') === `/invitation?token=${token}`);
  assert.match(page.url(), /\/sign-up\?next=%2Finvitation%3Ftoken%3Dinvite-browser-token$/);
  await page.getByLabel('Your name').fill('Test Member');
  await page.getByLabel('Email address').fill('member@example.test');
  await page.getByLabel('Password').fill('a-long-test-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL(`${origin}/invitation?token=${token}`);
  assert.equal(submittedCallback, `${origin}/invitation?token=${token}`);

  signedIn = false;
  await page.goto(`${origin}/invitation?token=${token}`);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === `/invitation?token=${token}`);
  assert.match(page.url(), /\/sign-in\?next=%2Finvitation%3Ftoken%3Dinvite-browser-token$/);
  await page.getByLabel('Email address').fill('member@example.test');
  await page.getByLabel('Password').fill('a-long-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`${origin}/invitation?token=${token}`);

  await page.goto(`${origin}/claims?id=report-visible`);
  await page.getByRole('heading', { name: 'Visible email report' }).waitFor();
  await page.goto(`${origin}/claims?id=report-other-company`);
  await page.getByRole('status').getByText('Report not found or you do not have access to it.').waitFor();

  signedIn = false;
  await page.goto(`${origin}/claims?id=report-visible`);
  await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === '/claims?id=report-visible');
  console.log('Browser flows passed: invitation sign-up/sign-in return, report deep link, cross-company denial and signed-out return.');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
