import assert from 'node:assert/strict';

const companyId = '00000000-0000-4000-8000-000000000001';
const reportId = '00000000-0000-4000-8000-000000000002';

const company = { id: 'member-1', company_id: companyId, name: 'Browser test company', currency: 'EUR', role: 'admin' };
const user = { name: 'Browser Tester', email: 'browser@example.test', emailVerified: true };
const report = { id: reportId, owner_id: 'member-1', title: 'Travel draft', currency: 'EUR', version: 1, revision: 1, state: 'draft', due_date: null, total_minor: '0' };

async function mockWorkspaceApis(page) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let body = {};
    if (url.pathname === '/api/me') body = { user, companies: [company] };
    else if (url.pathname === '/api/auth/list-sessions') body = [];
    else if (url.pathname === '/api/settings') body = {
      company: { id: companyId, name: company.name, currency: 'EUR', version: 1, receipt_threshold_minor: '1000' },
      role: 'admin', people: [], teams: [{ id: 'team-1', name: 'Operations', active: true }], assignments: [],
      categories: [{ id: 'category-1', name: 'Travel', active: true, threshold_minor: null }],
      costCenters: [{ id: 'center-1', name: 'HQ', active: true }], invitations: [], deliveries: [],
      emailDelivery: { configured: false, pending: '0', retrying: '0' },
    };
    else if (url.pathname === '/api/claims' && url.searchParams.has('id')) body = {
      report, lines: [{ id: 'line-1', merchant: 'Train', expense_date: '2026-01-02', category_id: 'category-1', purpose: 'Client visit', billable: false, cost_center_id: 'center-1', notes: '', original_amount: '25.00', original_minor: '2500', original_currency: 'EUR', company_minor: '2500', company_currency: 'EUR', rate: '1', rate_date: null, rounding: 'half_even', entered_by: 'member-1' }], receipts: [], comments: [{ id: 'comment-1', author: 'Browser Tester', author_id: 'member-1', body: 'Draft note', removed_at: null, created_at: '2026-01-01T12:00:00.000Z', canManage: true, edited: false }],
      removedReceipts: [], olderCommentsBefore: null, reviewers: [], canDelete: false, reasonAsked: false, canAskReason: false, canReassign: false, approvals: [], exceptions: [], totalMinor: '0', totalIncomplete: false, isOwner: true, canEdit: true, canOverride: true, canDecide: false, canStartReview: false, canExport: false, canCorrect: false, canArchive: false, canRestore: false,
    };
    else if (url.pathname === '/api/claims') body = {
      reports: [report], categories: [{ id: 'category-1', name: 'Travel' }], costCenters: [{ id: 'center-1', name: 'HQ' }],
      company: { currency: 'EUR', name: company.name }, count: 1, pages: 1, waitingForMeCount: 0, statusTotals: [],
    };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

const pages = [
  ['/sign-in', 'Welcome back'],
  ['/sign-up', 'Create your account'],
  ['/forgot-password', 'Reset your password'],
  ['/reset-password?token=browser-test', 'Choose a new password'],
  ['/invitation?token=browser-test', 'Join your company'],
  ['/', 'Hello, Browser Tester'],
  ['/claims', 'Expense reports'],
  [`/claims?id=${reportId}`, 'Travel draft'],
  [`/claims?id=${reportId}&expense=line-1`, 'Expense 1 · Train'],
  ['/settings?section=general', 'General'],
  ['/settings?section=password', 'Password'],
];

export async function auditMobileInputs(page, origin) {
  await mockWorkspaceApis(page);
  const failures = [];
  const counts = [];
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [path, heading] of pages) {
      await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
      await page.waitForTimeout(50);
      const result = await page.evaluate(() => {
        const controls = [...document.querySelectorAll('input,select,textarea')].filter(el => {
          const type = (el.getAttribute('type') || '').toLowerCase();
          if (el instanceof HTMLInputElement && ['checkbox', 'radio', 'file', 'hidden'].includes(type)) return false;
          const style = getComputedStyle(el), rect = el.getBoundingClientRect();
          // A choice list keeps its value in a hidden field of one pixel that nobody can reach.
          if (el.getAttribute('aria-hidden') === 'true' && el.tabIndex === -1 && rect.width <= 1 && rect.height <= 1) return false;
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        });
        return {
          controls: controls.map(el => ({
            tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', name: el.getAttribute('name') || el.getAttribute('aria-label') || '',
            fontSize: getComputedStyle(el).fontSize,
          })),
          labels: [...document.querySelectorAll('.claim-field')].filter(el => {
            const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          }).map(el => ({ text: el.childNodes[0]?.textContent?.trim() || el.textContent.trim(), fontSize: getComputedStyle(el).fontSize })),
          dates: [...document.querySelectorAll('[data-date-field]')].filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
          }).map(el => {
            const card = el.closest('.claim-card, [role="dialog"]');
            if (!card) return null;
            const inputRect = el.getBoundingClientRect(), cardRect = card.getBoundingClientRect();
            return { name: el.getAttribute('data-date-field') || '', inputRight: inputRect.right, cardRight: cardRect.right };
          }).filter(Boolean),
        };
      });
      counts.push(`${width}px ${path}: ${result.controls.length} visible controls`);
      for (const control of result.controls) {
        if (Number.parseFloat(control.fontSize) < 16) failures.push(`${width}px ${path}: ${control.tag}[type=${control.type || 'default'}][name=${control.name}] computed ${control.fontSize}`);
      }
      for (const label of result.labels) {
        if (label.fontSize !== '14px') failures.push(`${width}px ${path}: label ${label.text} computed ${label.fontSize}, expected 14px`);
      }
      for (const date of result.dates) {
        if (date.inputRight > date.cardRight + 1) failures.push(`${width}px ${path}: date field ${date.name} exceeds its card (${date.inputRight.toFixed(1)} > ${date.cardRight.toFixed(1)})`);
      }
    }
  }
  assert.deepEqual(failures, [], `Mobile input-size audit failed:\n${failures.join('\n')}`);
  console.log(`PASS: built-page mobile input audit at 390px and 320px. ${counts.join('; ')}.`);
}
