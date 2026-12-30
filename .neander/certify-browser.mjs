import { expect } from '@playwright/test';

export async function verifyReportDraftRecovery(page, {
  origin, companyId, otherCompanyId, owner, reviewer, reviewerCookies, outsiderCookies, password,
  reportId, otherReportId, otherTitle,
}) {
  const title = page.getByLabel('Report title', { exact: true });
  const comment = page.getByLabel('Add a comment', { exact: true });
  // The title is edited where it stands: the field shows after the pencil, or when unsaved text comes back.
  const editTitle = page.getByRole('button', { name: 'Edit report title', exact: true });
  const saveTitle = page.getByRole('button', { name: 'Save', exact: true });
  const titleProblem = page.locator('#title-problem');
  const startTitle = async text => {
    await editTitle.click();
    await title.fill(text);
  };
  const company = page.getByRole('button', { name: /^Switch workspace, now / });
  const companyNames = new Map();
  const expectCompany = async (id, options) => {
    await expect(company).toHaveAccessibleName(`Switch workspace, now ${companyNames.get(id)}`, options);
  };
  const chooseCompany = async id => {
    await company.click();
    await page.getByRole('menuitemradio', { name: companyNames.get(id) }).click();
  };
  const readCompanies = async () => {
    const workspace = await (await page.request.get(origin + '/api/me')).json();
    for (const membership of workspace.companies) companyNames.set(membership.company_id, membership.name);
    return workspace.companies;
  };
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

  const expectPoll = expect.configure({ timeout: 12000 });
  const readNotice = page.locator('#claim-report-read-feedback');
  const actionNotice = page.locator('#claim-report-action-feedback');
  const connectionError = 'Could not connect to Neander Expense Management. Check your connection and try again.';
  const unconfirmedSave = 'Neander Expense Management could not confirm this save. It may already have been saved. Check the report before retrying.';
  const ownerList = request => matchesRead(request, null, owner.memberId);
  const ownerDetail = request => matchesRead(request, reportId, owner.memberId);

  async function checkDetailFailure(respond, verify) {
    const handle = route => ownerDetail(route.request()) ? respond(route) : route.fallback();
    await page.route(endpoint, handle);
    try {
      await verify();
    } finally {
      await page.unroute(endpoint, handle);
    }
    await expectPoll(readNotice).toHaveCount(0);
    await expectDraftsRestored();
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
            await expectCompany(companyId);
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
  await readCompanies();
  await page.goto(origin + '/claims');
  await chooseCompany(companyId);
  await page.goto(origin + targetPath);
  await startTitle(draftTitle);
  await comment.fill(draftComment);

  await checkDetailFailure(route => route.abort('timedout'), async () => {
    await expectPoll(readNotice).toHaveText(connectionError);
    await expectDraftsRestored();
  });
  console.info('PASS: a timed-out detail read keeps the report and both drafts open through retry.');

  const policyError = 'Open this receipt or report from Neander Expense Management.';
  await checkDetailFailure(route => route.fulfill({ status: 403, json: { error: policyError } }), async () => {
    await expectPoll(readNotice).toHaveText(policyError);
    await expectDraftsRestored();
  });
  console.info('PASS: an unclassified policy response keeps the report open. GET /api/claims 403');

  const missingReport = 'Report not found or you do not have access to it.';
  let recoveryPhase = 'denied';
  const failDuringRecovery = async route => {
    if (ownerDetail(route.request())) {
      if (recoveryPhase === 'denied') {
        return route.fulfill({ status: 404, json: { error: 'Report not found.', access: 'report' } });
      }
      if (recoveryPhase === 'detail-offline') return route.abort('failed');
    }
    if (recoveryPhase === 'list-offline' && ownerList(route.request())) return route.abort('failed');
    return route.fallback();
  };
  await page.route(endpoint, failDuringRecovery);
  try {
    await expectPoll(readNotice).toHaveText(missingReport);
    await expectEditorsClosed();
    recoveryPhase = 'detail-offline';
    await expectPoll(readNotice).toHaveText('Could not verify report access. Check your connection and try again.');
    await expectEditorsClosed();
    console.info('PASS: a failed detail retry after GET /api/claims 404 shows connection feedback and keeps both editors hidden.');
    const detailRecovered = page.waitForResponse(response => ownerDetail(response.request()) && response.ok());
    const listFailed = page.waitForEvent('requestfailed', { predicate: ownerList });
    recoveryPhase = 'list-offline';
    await Promise.all([detailRecovered, listFailed]);
    await expectPoll(readNotice).toHaveText(connectionError);
    await expect(page).toHaveURL(origin + targetPath);
  } finally {
    await page.unroute(endpoint, failDuringRecovery);
  }
  await expectPoll(readNotice).toHaveCount(0);
  await expectDraftsRestored();
  console.info('PASS: an authorized detail read clears a prior GET /api/claims 404 even when the list request fails.');

  const companyError = 'You do not have access to this company.';
  const workspacePath = origin + '/api/me';
  const workspaceWithoutCompany = async route => {
    const response = await route.fetch();
    await expect(response).toBeOK();
    const workspace = await response.json();
    workspace.companies = workspace.companies.filter(membership => membership.company_id !== companyId);
    await route.fulfill({ json: workspace });
  };
  await page.route(workspacePath, workspaceWithoutCompany);
  try {
    await checkDetailFailure(route => route.fulfill({
      status: 403, json: { error: companyError, access: 'company' },
    }), async () => {
      const revalidated = page.waitForResponse(response => response.url() === workspacePath && response.ok());
      await expectPoll(readNotice).toHaveText(companyError);
      await expectEditorsClosed();
      await revalidated;
    });
  } finally {
    await page.unroute(workspacePath, workspaceWithoutCompany);
  }
  await expectCompany(companyId);
  console.info('PASS: the same account recovers the open report after a company denial. GET /api/claims 403');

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
    const mismatch = page.waitForResponse(response => ownerDetail(response.request()) && response.status() === 403);
    await page.context().addCookies(reviewerCookies);
    await mismatch;
    console.info('GET /api/claims 403');
  });
  await expect(comment).toHaveValue('');
  await expect(title).toHaveCount(0);
  console.info('PASS: switching accounts on the open report hides the previous account’s drafts.');

  await expect(await signIn()).toBeOK();
  await page.goto(origin + targetPath);
  await expectDraftsRestored();
  const companyDenial = page.waitForResponse(response => ownerDetail(response.request()) && response.status() === 403);
  await page.context().addCookies(outsiderCookies);
  expect((await (await companyDenial).json()).access).toBe('company');
  // This account has one company, so its name shows and there is nothing to switch to.
  await expectPoll(page.locator('[data-side-home]').first()).toContainText(companyNames.get(otherCompanyId));
  await expect(company).toHaveCount(0);
  await expectPoll(readNotice).toHaveText(missingReport);
  await expectEditorsClosed();
  await expect(page).toHaveURL(origin + targetPath);
  console.info('PASS: an account outside the selected company gets its own company without reloading. GET /api/claims 403');

  await expect(await signIn()).toBeOK();
  await page.goto(origin + reportPath(otherReportId));
  await expect(page.getByRole('heading', { name: otherTitle, exact: true })).toBeVisible();
  await expect(title).toHaveCount(0);
  await expect(comment).toHaveValue('');

  await chooseCompany(otherCompanyId);
  await page.waitForURL(origin + '/claims');
  const [denied] = await Promise.all([
    page.waitForResponse(response => endpoint(new URL(response.url())) &&
      new URL(response.url()).searchParams.get('id') === reportId),
    page.goto(origin + targetPath),
  ]);
  expect(denied.status()).toBe(404);
  console.info('GET /api/claims 404');
  await expect(readNotice).toHaveText(missingReport);
  await expectEditorsClosed();
  await chooseCompany(companyId);
  await page.waitForURL(origin + '/claims');
  await page.goto(origin + targetPath);
  await expectDraftsRestored();
  console.info('PASS: drafts are isolated by report and company, and denied access leaves both editors closed.');

  const waitForListRefresh = () => page.waitForResponse(response =>
    matchesRead(response.request(), null, owner.memberId) && response.ok());

  await title.fill('');
  await saveTitle.click();
  await expect(titleProblem).toHaveText('Enter a title.');
  await waitForListRefresh();
  await expect(titleProblem).toHaveText('Enter a title.');
  await expect(title).toHaveValue('');
  console.info('PASS: save validation feedback and the unsaved input survive a successful poll.');

  await title.fill(draftTitle);
  await Promise.all([waitForListRefresh(), saveTitle.click()]);
  await expect(page.getByRole('heading', { name: draftTitle.trim(), exact: true })).toBeVisible();
  await waitForListRefresh();
  await expect(actionNotice).toHaveText('Saved.');
  console.info('PASS: save feedback remains visible across the immediate refresh and a successful poll.');

  await page.getByRole('button', { name: 'Post comment', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comments' }).locator('p').filter({ hasText: draftComment })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: draftTitle.trim(), exact: true })).toBeVisible();
  await expect(title).toHaveCount(0);
  await expect(comment).toHaveValue('');
  console.info('PASS: successful saves clear both drafts after reload.');

  await page.goto(origin + '/claims');
  const newTitle = 'Fictional trip for save feedback';
  const attemptedTitle = 'Fictional trip with revised title';
  await page.getByRole('button', { name: 'New report', exact: true }).first().click();
  await page.getByLabel('New report title', { exact: true }).fill(newTitle);
  await page.getByRole('button', { name: 'Create draft', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/claims' && url.searchParams.has('id'));
  await expect(page.getByRole('heading', { name: newTitle, exact: true })).toBeVisible();
  await expect(actionNotice).toHaveText('Saved.');
  const createdId = new URL(page.url()).searchParams.get('id');
  await startTitle(attemptedTitle);
  const failRename = route => route.request().method() === 'POST' ? route.abort('failed') : route.fallback();
  await page.route(endpoint, failRename);
  try {
    await saveTitle.click();
    await expect(actionNotice).toHaveText(unconfirmedSave);
    await waitForListRefresh();
    await expect(actionNotice).toHaveText(unconfirmedSave);
    await expect(title).toHaveValue(attemptedTitle);
  } finally {
    await page.unroute(endpoint, failRename);
  }
  console.info('PASS: a failed rename replaces draft creation feedback and preserves the title through polling.');

  const createdDetail = request => matchesRead(request, createdId, owner.memberId);
  const failDetail = route => createdDetail(route.request()) ? route.abort('failed') : route.fallback();
  await page.route(endpoint, failDetail);
  try {
    await saveTitle.click();
    await expect(actionNotice).toHaveText('Saved.');
    await expectPoll(readNotice).toHaveText(connectionError);
    await expect(actionNotice).toHaveText('Saved.');
  } finally {
    await page.unroute(endpoint, failDetail);
  }
  await expectPoll(page.getByRole('heading', { name: attemptedTitle, exact: true })).toBeVisible();
  console.info('PASS: an acknowledged rename stays visible alongside a failed follow-up detail read.');

  const slowTitle = '  Fictional trip after a slow save  ';
  let releaseRename;
  const holdRename = new Promise(resolve => { releaseRename = resolve; });
  const holdRenameResponse = async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    await expect(response).toBeOK();
    await holdRename;
    // The browser may already have cancelled this request at its deadline.
    await route.abort('failed').catch(() => {});
  };
  await startTitle(slowTitle);
  await page.route(endpoint, holdRenameResponse);
  try {
    await saveTitle.click();
    await expect(actionNotice).toHaveText(unconfirmedSave, { timeout: 22000 });
    await expect(saveTitle).toBeEnabled();
    await expectPoll(page.getByRole('heading', { name: slowTitle.trim(), exact: true })).toBeVisible();
    await expect(title).toHaveValue(slowTitle);
    await expect(actionNotice).toHaveText(unconfirmedSave);
  } finally {
    releaseRename();
    await page.unroute(endpoint, holdRenameResponse);
  }
  console.info('PASS: a stalled rename reports an unconfirmed save, preserves the draft, and resumes polling.');

  const unacknowledgedComment = 'Fictional comment saved before the connection dropped';
  const dropCommentAcknowledgement = async route => {
    const request = route.request();
    if (request.method() !== 'POST' || request.postDataJSON()?.action !== 'comment') return route.fallback();
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort('failed');
  };
  const comments = page.getByRole('region', { name: 'Comments' });
  await comment.fill(unacknowledgedComment);
  await page.route(endpoint, dropCommentAcknowledgement);
  try {
    await page.getByRole('button', { name: 'Post comment', exact: true }).click();
    await expect(actionNotice).toHaveText(unconfirmedSave);
    await expectPoll(comments.locator('p').filter({ hasText: unacknowledgedComment })).toHaveCount(1);
    await expect(comment).toHaveValue(unacknowledgedComment);
    await expect(actionNotice).toHaveText(unconfirmedSave);
  } finally {
    await page.unroute(endpoint, dropCommentAcknowledgement);
  }
  console.info('PASS: a committed comment with a lost acknowledgement shows an unconfirmed-save notice and appears once after polling.');

}
