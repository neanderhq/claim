import { expect } from '@playwright/test';

export async function verifyReportDraftRecovery(page, {
  origin, companyId, otherCompanyId, reportId, otherReportId, deniedReportId, owner, reviewer, password,
}) {
  const reportPath = '/claims?' + new URLSearchParams({ id: reportId });
  const title = page.getByLabel('Report title', { exact: true });
  const comment = page.getByLabel('Add a comment', { exact: true });
  const draftTitle = ' Draft title for the fictional workshop ';
  const draftComment = 'Draft comment for the fictional workshop';
  const claims = /\/api\/claims(?:\?|$)/;
  const signIn = credentials => page.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: credentials.email, password },
  });
  const signOut = () => page.request.post(origin + '/api/auth/sign-out', { headers: { origin }, data: {} });
  const expectHidden = async () => {
    await expect(title).toHaveCount(0);
    await expect(comment).toHaveCount(0);
  };
  const expectRestored = async () => {
    await expect(title).toHaveValue(draftTitle);
    await expect(comment).toHaveValue(draftComment);
  };
  async function rejectedSave(button, status) {
    const response = page.waitForResponse(result => {
      const url = new URL(result.url());
      return url.origin === origin && url.pathname === '/api/claims' && result.request().method() === 'POST';
    });
    await page.getByRole('button', { name: button, exact: true }).click();
    expect((await response).status()).toBe(status);
    console.info(`POST /api/claims ${status}`);
  }
  async function deniedReport(id) {
    const response = page.waitForResponse(result => {
      const url = new URL(result.url());
      return url.origin === origin && url.pathname === '/api/claims' &&
        url.searchParams.get('id') === id && result.request().method() === 'GET';
    });
    await page.goto(origin + '/claims?' + new URLSearchParams({ id }));
    expect((await response).status()).toBe(404);
    await expect(page.getByRole('status')).toHaveText('Report not found or you do not have access to it.');
    await expectHidden();
    console.info('GET /api/claims 404');
  }

  let readGate;
  await page.route(claims, async route => {
    if (route.request().method() === 'GET' && readGate) await readGate;
    await route.continue();
  });
  await page.goto(origin + '/claims');
  await page.getByLabel('Active company').selectOption(companyId);
  await page.goto(origin + reportPath);
  await title.fill(draftTitle);
  await comment.fill(draftComment);

  // Hold every follow-up read while the real server rejects the expired session.
  let releaseReads;
  readGate = new Promise(resolve => { releaseReads = resolve; });
  try {
    await expect(await signOut()).toBeOK();
    await rejectedSave('Rename report', 401);
    await expectHidden();
    await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === reportPath);
    await page.getByLabel('Email address').fill(owner.email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(origin + reportPath);
    await expectHidden();
  } finally {
    readGate = undefined;
    releaseReads();
  }
  await expectRestored();
  console.info('PASS: expired session hides both editors and the same user recovers both drafts after an authorized read.');

  // Switch the browser's real session while the old report screen is still mounted.
  readGate = new Promise(resolve => { releaseReads = resolve; });
  try {
    await expect(await signOut()).toBeOK();
    await expect(await signIn(reviewer)).toBeOK();
    await rejectedSave('Post comment', 403);
    await expectHidden();
  } finally {
    readGate = undefined;
    releaseReads();
  }
  await expect(comment).toHaveValue('');
  await expect(title).toHaveCount(0);
  console.info('PASS: account mismatch hides the editor while reads are pending, and the authorized reviewer sees no draft.');

  await expect(await signOut()).toBeOK();
  await expect(await signIn(owner)).toBeOK();
  await page.goto(origin + '/claims?' + new URLSearchParams({ id: otherReportId }));
  await expect(title).toBeVisible();
  await expect(title).not.toHaveValue(draftTitle);
  await expect(comment).toHaveValue('');
  await deniedReport(deniedReportId);

  await page.getByLabel('Active company').selectOption(otherCompanyId);
  await page.waitForURL(origin + '/claims');
  await deniedReport(reportId);
  await page.getByLabel('Active company').selectOption(companyId);
  await page.waitForURL(origin + '/claims');
  await page.goto(origin + reportPath);
  await expectRestored();
  console.info('PASS: report and company isolation preserve the original drafts and keep denied editors closed.');

  await page.getByRole('button', { name: 'Rename report', exact: true }).click();
  await expect(page.getByRole('heading', { name: draftTitle.trim(), exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Post comment', exact: true }).click();
  await expect(page.getByText(draftComment, { exact: true })).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue(draftTitle.trim());
  await expect(comment).toHaveValue('');
  console.info('PASS: saving uses the server title and clears the posted comment draft.');
}
