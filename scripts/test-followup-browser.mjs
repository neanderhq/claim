import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { choose } from './form-controls.mjs';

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
  await page.addInitScript(() => sessionStorage.setItem('claim-line:company-a:report-visible:line-x', JSON.stringify({ currency: 'USD', rate: '1', rateDate: '2026-11-20' })));
  let signedIn = false;
  await page.route('**/api/me', route => route.fulfill(signedIn
    ? { json: { user: { name: 'Test Member', email: 'member@example.test', emailVerified: true }, companies: [{ id: 'member-a', company_id: 'company-a', name: 'Company A', currency: 'EUR', role: 'employee' }] } }
    : { status: 401, json: { error: 'Not signed in' } }));
  await page.route('**/api/auth/sign-in/email', async route => {
    signedIn = true;
    await route.fulfill({ json: { user: { id: 'user-a' } } });
  });
  await page.route('**/api/claims**', route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('id')) {
      if (url.searchParams.get('id') === 'report-visible') return route.fulfill({ json: { report: { id: 'report-visible', title: 'Visible email report', owner_id: 'user-a', currency: 'EUR', version: 1, revision: 1, state: 'draft', due_date: null }, lines: [{ id: 'line-x', merchant: 'Coffee', expense_date: '2026-11-20', category_id: null, purpose: 'Meeting', billable: false, cost_center_id: null, notes: '', original_amount: null, original_minor: null, original_currency: 'EUR', company_minor: null, company_currency: 'EUR', rate: '1', rate_date: null, rounding: 'half-even', entered_by: 'user-a' }], receipts: [], comments: [], removedReceipts: [], olderCommentsBefore: null, reviewers: [], canDelete: false, reasonAsked: false, canAskReason: false, canReassign: false, approvals: [], exceptions: [], totalMinor: '0', totalIncomplete: true, isOwner: true, canEdit: true, canOverride: false, canDecide: false, canStartReview: false, canExport: false, canCorrect: false, canArchive: false, canRestore: false } });
      return route.fulfill({ status: 404, json: { error: 'Report not found.', access: 'report' } });
    }
    return route.fulfill({ json: { reports: [], categories: [], costCenters: [], company: { currency: 'EUR', name: 'Company A' }, count: 0, pages: 1, waitingForMeCount: 0, statusTotals: [] } });
  });

  const token = 'invite-browser-token';
  await page.goto(`${origin}/invitation?token=${token}`);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === `/invitation?token=${token}`);
  assert.match(page.url(), /\/sign-in\?next=%2Finvitation%3Ftoken%3Dinvite-browser-token$/);
  await page.getByLabel('Email address').fill('member@example.test');
  await page.getByLabel('Password', { exact: true }).fill('a-long-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(`${origin}/invitation?token=${token}`);

  await page.goto(`${origin}/claims?id=report-visible`);
  await page.getByRole('heading', { name: 'Visible email report' }).waitFor();
  await page.getByRole('button', { name: 'Open expense 1, Coffee' }).click();
  const lineForm = page.locator('#expense-form');
  await page.waitForFunction(() => { const form = document.querySelector('#expense-form'); return form?.querySelector('[name="rate"]')?.value === '' && form?.querySelector('[name="rateDate"]')?.value === ''; });
  assert.equal(await lineForm.getByLabel('Exchange rate').inputValue(), '');
  assert.equal(await lineForm.locator('[name="rateDate"]').inputValue(), '');
  await lineForm.getByLabel('Exchange rate').fill('0.9');
  await choose(page, lineForm, 'Original currency', 'JPY');
  assert.equal(await lineForm.getByLabel('Exchange rate').inputValue(), '');
  assert.equal(await lineForm.locator('[name="rateDate"]').inputValue(), '');
  await choose(page, lineForm, 'Original currency', 'EUR');
  assert.equal(await lineForm.getByLabel('Exchange rate').count(), 0, 'the company currency needs no rate');

  // Back while another page is still on its way, to another address of the same page: the loading logo leaves.
  await page.goto(`${origin}/settings?section=profile`);
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Appearance' }).click();
  await page.waitForURL(url => url.searchParams.get('section') === 'appearance');
  await page.getByRole('heading', { name: 'Appearance' }).waitFor();
  const held = url => url.pathname === '/claims' && url.searchParams.has('_rsc');
  await page.route(held, async route => { await delay(3000); await route.continue().catch(() => {}); });
  await page.locator('#app-sidebar').getByRole('link', { name: 'Expense reports', exact: true }).click();
  await page.locator('[data-page-loader]').waitFor();
  await page.goBack();
  await page.waitForURL(url => url.searchParams.get('section') === 'profile');
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  await delay(3500);
  assert.equal(await page.locator('[data-page-loader]').count(), 0, 'the loading logo stayed after Back');
  await page.unroute(held);

  await page.goto(`${origin}/claims?id=report-other-company`);
  await page.getByRole('status').getByText('Report not found or you do not have access to it.').waitFor();

  signedIn = false;
  await page.goto(`${origin}/claims?id=report-visible`);
  await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === '/claims?id=report-visible');
  console.log('Browser flows passed: invitation sign-up/sign-in return, report deep link, cross-company denial, Back during a slow page and signed-out return.');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
