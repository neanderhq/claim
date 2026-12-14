import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { freePort, waitReady } from './test-server.mjs';

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  env: { ...process.env, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port) },
  stdio: ['ignore', 'inherit', 'inherit'],
});

const primaryReport = '/claims?id=report-visible';
const initialTitle = 'Visible email report';
const draftTitle = 'Fictional travel title';
const draftComment = 'Fictional travel comment';
const companies = [
  { company_id: 'company-a', name: 'Company A', currency: 'EUR', role: 'employee' },
  { company_id: 'company-b', name: 'Company B', currency: 'EUR', role: 'employee' },
];
const accounts = {
  'member@example.test': { id: 'user-a', name: 'Test Member', email: 'member@example.test', emailVerified: true },
  'other@example.test': { id: 'user-b', name: 'Other Member', email: 'other@example.test', emailVerified: true },
};
let browser;

try {
  await waitReady(origin, () => server.exitCode !== null);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    sessionStorage.setItem('claim-line:company-a:report-visible:line-x', JSON.stringify({
      currency: 'USD', rate: '1', rateDate: '2026-11-20',
    }));
  });
  const title = page.getByLabel('Report title', { exact: true });
  const comment = page.getByLabel('Add a comment', { exact: true });
  let user = null;
  let denyReport = false;
  let holdReportRead;
  let visibleTitle = initialTitle;
  let version = 1;
  const comments = [];
  const unauthorized = { status: 401, json: { error: 'Not signed in' } };

  await page.route('**/api/me', route => route.fulfill(user ? { json: { user, companies } } : unauthorized));
  await page.route('**/api/auth/sign-in/email', route => {
    user = accounts[route.request().postDataJSON().email];
    assert.ok(user, 'Expected a fictional account');
    return route.fulfill({ json: { user } });
  });
  await page.route('**/api/claims**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const company = companies.find(candidate => candidate.company_id === request.headers()['x-claim-company']);
    if (!user) return route.fulfill(unauthorized);
    assert.ok(company, 'Expected a fictional company');
    if (request.method() === 'POST') {
      const payload = request.postDataJSON();
      assert.equal(payload.draftViewerId, user.id);
      assert.equal(company.company_id, 'company-a');
      assert.equal(payload.reportId, 'report-visible');
      if (payload.action === 'title') {
        assert.equal(payload.title, draftTitle);
        visibleTitle = payload.title;
        version++;
      } else {
        assert.equal(payload.action, 'comment');
        assert.equal(payload.body, draftComment);
        comments.push({
          id: 'posted-comment', author: user.name, body: payload.body, created_at: '2026-11-20T12:00:00Z',
        });
      }
      return route.fulfill({ json: { saved: true } });
    }
    const id = url.searchParams.get('id');
    if (!id) return route.fulfill({
      json: {
        reports: [], categories: [], costCenters: [], company: { currency: 'EUR', name: company.name },
        count: 0, pages: 1, waitingForMeCount: 0, statusTotals: [],
      },
    });
    if (denyReport || !['report-visible', 'report-secondary'].includes(id)) {
      return route.fulfill({ status: 404, json: { error: 'Report not found.' } });
    }
    if (holdReportRead) await holdReportRead;
    const primary = company.company_id === 'company-a' && id === 'report-visible';
    return route.fulfill({
      json: {
        viewerId: user.id,
        report: {
          id, company_id: company.company_id, title: primary ? visibleTitle : 'Other fictional report',
          owner_id: user.id, currency: 'EUR', version, revision: 1, state: 'draft', due_date: null,
        },
        lines: primary ? [{
          id: 'line-x', merchant: 'Coffee', expense_date: '2026-11-20', category_id: null, purpose: 'Meeting',
          billable: false, cost_center_id: null, notes: '', original_amount: null, original_minor: null,
          original_currency: 'EUR', company_minor: null, company_currency: 'EUR', rate: '1', rate_date: null,
          rounding: 'half-even', entered_by: user.id,
        }] : [],
        comments: primary ? comments : [], receipts: [], approvals: [], exceptions: [], totalMinor: '0',
        totalIncomplete: true, isOwner: true, canEdit: true, canOverride: false, canDecide: false,
        canStartReview: false, canCorrect: false, canRestore: false,
      },
    });
  });

  async function signIn(email) {
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('a-long-test-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
  }

  async function waitForReportSignIn() {
    await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === primaryReport);
    await expect(title).toHaveCount(0);
    await expect(comment).toHaveCount(0);
  }

  const storedDrafts = () => page.evaluate(() => Object.keys(sessionStorage)
    .filter(key => key.startsWith('claim-report-text:'))
    .map(key => sessionStorage.getItem(key)));

  const token = 'invite-browser-token';
  await page.goto(`${origin}/invitation?token=${token}`);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === `/invitation?token=${token}`);
  assert.match(page.url(), /\/sign-in\?next=%2Finvitation%3Ftoken%3Dinvite-browser-token$/);
  await signIn('member@example.test');
  await page.waitForURL(`${origin}/invitation?token=${token}`);

  await page.goto(origin + primaryReport);
  await expect(title).toHaveValue(initialTitle);
  const lineForm = page.locator('article.claim-card form').first();
  await expect(lineForm.getByLabel(/Manual rate:/)).toHaveValue('');
  await expect(lineForm.getByLabel('Rate date (required for foreign currency)')).toHaveValue('');
  await lineForm.getByLabel('Original currency').selectOption('USD');
  await expect(lineForm.getByLabel(/Manual rate:/)).toHaveValue('');
  await expect(lineForm.getByLabel('Rate date (required for foreign currency)')).toHaveValue('');
  await title.fill(draftTitle);
  await comment.fill(draftComment);

  // The report poll reads the claims list before requesting report detail.
  const expiredRead = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === origin && url.pathname === '/api/claims' && url.searchParams.has('page') &&
      response.request().method() === 'GET' && response.status() === 401;
  });
  user = null;
  await expiredRead;
  await waitForReportSignIn();

  let releaseReportRead;
  holdReportRead = new Promise(resolve => { releaseReportRead = resolve; });
  try {
    const readStarted = page.waitForRequest(request =>
      request.method() === 'GET' && request.url() === origin + '/api' + primaryReport);
    await signIn('member@example.test');
    await page.waitForURL(origin + primaryReport);
    await readStarted;
    await expect(title).toHaveCount(0);
    await expect(comment).toHaveCount(0);
  } finally {
    releaseReportRead();
    holdReportRead = undefined;
  }
  await expect(title).toHaveValue(draftTitle);
  await expect(comment).toHaveValue(draftComment);

  denyReport = true;
  await page.getByRole('status').getByText('Report not found or you do not have access to it.').waitFor();
  await expect(title).toHaveCount(0);
  await expect(comment).toHaveCount(0);
  denyReport = false;

  await page.goto(origin + '/claims?id=report-secondary');
  await expect(title).toHaveValue('Other fictional report');
  await expect(comment).toHaveValue('');
  await page.getByLabel('Active company').selectOption('company-b');
  await page.waitForURL(origin + '/claims');
  await page.goto(origin + primaryReport);
  await expect(title).toHaveValue('Other fictional report');
  await expect(comment).toHaveValue('');
  await page.getByLabel('Active company').selectOption('company-a');
  await page.waitForURL(origin + '/claims');

  user = null;
  await page.goto(origin + primaryReport);
  await waitForReportSignIn();
  await signIn('other@example.test');
  await expect(title).toHaveValue(initialTitle);
  await expect(comment).toHaveValue('');

  user = null;
  await page.goto(origin + primaryReport);
  await waitForReportSignIn();
  await signIn('member@example.test');
  await expect(title).toHaveValue(draftTitle);
  await expect(comment).toHaveValue(draftComment);

  await page.getByRole('button', { name: 'Rename report' }).click();
  await expect(page.getByRole('heading', { name: draftTitle, exact: true })).toBeVisible();
  await expect(comment).toHaveValue(draftComment);
  await expect.poll(storedDrafts).toEqual([draftComment]);
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.getByText(draftComment)).toBeVisible();
  await expect(comment).toHaveValue('');
  await expect.poll(storedDrafts).toEqual([]);

  await page.reload();
  await expect(title).toHaveValue(draftTitle);
  await expect(comment).toHaveValue('');
  console.log('Browser flows passed: invitation return, expense rate recovery, authorized report text recovery, denied access, account/company/report isolation and independent draft cleanup.');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
