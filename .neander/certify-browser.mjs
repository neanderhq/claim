import { expect } from '@playwright/test';

export async function verifyReportDraftRecovery(page, {
  origin, companyId, otherCompanyId, owner, reviewer, reviewerCookies, password,
  reportId, otherReportId, otherTitle,
}) {
  const title = page.getByLabel('Report title', { exact: true });
  const comment = page.getByLabel('Add a comment', { exact: true });
  const company = page.getByLabel('Active company');
  const draftTitle = ' Draft title for the fictional workshop ';
  const draftComment = 'Draft comment for the fictional workshop';
  const reportPath = id => '/claims?' + new URLSearchParams({ id });
  const targetPath = reportPath(reportId);
  const endpoint = url => url.origin === origin && url.pathname === '/api/claims';
  const matchesRead = (request, id, memberId) => {
    const url = new URL(request.url());
    return endpoint(url) && request.method() === 'GET' && url.searchParams.get('id') === id &&
      request.headers()['x-claim-member'] === memberId;
  };
  const signIn = () => page.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: owner.email, password },
  });

  async function expectEditorsClosed() {
    await expect(title).toHaveCount(0);
    await expect(comment).toHaveCount(0);
  }

  async function expectDraftsRestored() {
    await expect(title).toHaveValue(draftTitle);
    await expect(comment).toHaveValue(draftComment);
  }

  async function holdAuthorizedRead(memberId, resume) {
    const matches = request => matchesRead(request, reportId, memberId);
    const handle = async route => {
      if (matches(route.request())) await gate;
      await route.continue();
    };
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(endpoint, handle);
    try {
      const [response] = await Promise.all([
        page.waitForResponse(result => matches(result.request())),
        (async () => {
          try {
            await Promise.all([page.waitForRequest(matches), resume()]);
            await expect(company).toHaveValue(companyId);
            await expectEditorsClosed();
          } finally {
            release();
          }
        })(),
      ]);
      expect(response.status()).toBe(200);
    } finally {
      release();
      await page.unroute(endpoint, handle);
    }
  }

  await expect(await signIn()).toBeOK();
  await page.goto(origin + '/claims');
  await company.selectOption(companyId);
  await page.goto(origin + targetPath);
  await title.fill(draftTitle);
  await comment.fill(draftComment);

  const [expired] = await Promise.all([
    page.waitForResponse(response => endpoint(new URL(response.url())) && response.status() === 401),
    (async () => {
      await expect(await page.request.post(origin + '/api/auth/sign-out', { headers: { origin }, data: {} })).toBeOK();
      await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('next') === targetPath);
    })(),
  ]);
  console.info(`${expired.request().method()} /api/claims 401`);
  await expectEditorsClosed();

  await page.getByLabel('Email address').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await holdAuthorizedRead(owner.memberId, async () => {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(origin + targetPath);
  });
  await expectDraftsRestored();
  console.info('PASS: expired session hides both editors and the same account recovers both drafts after the report read.');

  await holdAuthorizedRead(reviewer.memberId, async () => {
    const mismatch = page.waitForResponse(response => matchesRead(response.request(), null, owner.memberId) && response.status() === 403);
    await page.context().addCookies(reviewerCookies);
    await mismatch;
    console.info('GET /api/claims 403');
  });
  await expect(comment).toHaveValue('');
  await expect(title).toHaveCount(0);
  console.info('PASS: switching accounts on the open report hides the previous account’s drafts.');

  await expect(await signIn()).toBeOK();
  await page.goto(origin + reportPath(otherReportId));
  await expect(title).toHaveValue(otherTitle);
  await expect(comment).toHaveValue('');

  await company.selectOption(otherCompanyId);
  await page.waitForURL(origin + '/claims');
  const [denied] = await Promise.all([
    page.waitForResponse(response => endpoint(new URL(response.url())) &&
      new URL(response.url()).searchParams.get('id') === reportId),
    page.goto(origin + targetPath),
  ]);
  expect(denied.status()).toBe(404);
  console.info('GET /api/claims 404');
  await expect(page.getByRole('status')).toHaveText('Report not found or you do not have access to it.');
  await expectEditorsClosed();
  await company.selectOption(companyId);
  await page.waitForURL(origin + '/claims');
  await page.goto(origin + targetPath);
  await expectDraftsRestored();
  console.info('PASS: drafts are isolated by report and company, and denied access leaves both editors closed.');

  await page.getByRole('button', { name: 'Rename report', exact: true }).click();
  await expect(page.getByRole('heading', { name: draftTitle.trim(), exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Post comment', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comments' }).locator('p').filter({ hasText: draftComment })).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue(draftTitle.trim());
  await expect(comment).toHaveValue('');
  console.info('PASS: successful saves clear both drafts after reload.');
}
