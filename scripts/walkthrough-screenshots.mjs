import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';
import { choose, pickDay } from './form-controls.mjs';

const baseURL = process.env.BASE_URL;
const password = process.env.WALKTHROUGH_PASSWORD;
const actors = {
  owner: process.env.OWNER_EMAIL,
  manager: process.env.MANAGER_EMAIL,
  finance: process.env.FINANCE_EMAIL,
  admin: process.env.ADMIN_EMAIL,
};
for (const [name, value] of Object.entries({ BASE_URL: baseURL, WALKTHROUGH_PASSWORD: password, ...Object.fromEntries(Object.entries(actors).map(([key, email]) => [`${key.toUpperCase()}_EMAIL`, email])) })) {
  if (!value) throw new Error(`Set ${name} before running this walkthrough.`);
}

const outputDir = resolve('docs/screenshots');
await mkdir(outputDir, { recursive: true });
await mkdir(resolve('.neander_tmp'), { recursive: true });
const stagingDir = await mkdtemp(resolve('.neander_tmp/walkthrough-screenshots-'));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

async function assertTabReaches(button, precedingControl) {
  await button.scrollIntoViewIfNeeded();
  if (precedingControl) {
    await precedingControl.scrollIntoViewIfNeeded();
    await precedingControl.click();
  } else {
    await page.locator('body').click({ position: { x: 1, y: 1 } });
  }
  const focusedElements = [];
  for (let step = 0; step < 60; step += 1) {
    await page.keyboard.press('Tab');
    if (await button.evaluate((element) => element === document.activeElement)) return;
    focusedElements.push(await page.evaluate(() => {
      const element = document.activeElement;
      return `${element?.tagName.toLowerCase()}${element?.id ? `#${element.id}` : ''}${element?.getAttribute('aria-label') ? `[aria-label="${element.getAttribute('aria-label')}"]` : ''}: ${(element?.textContent || (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : '') || '').trim().slice(0, 80)}`;
    }));
  }
  console.error(`Focused elements before failure: ${focusedElements.join(' -> ')}`);
  throw new Error(`Tab did not reach the main button within 60 presses: ${await button.innerText()}`);
}

async function capture(desktopStep, mobileStep, role) {
  await page.screenshot({ path: resolve(stagingDir, `${desktopStep}-${role}-desktop.png`), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: resolve(stagingDir, `${mobileStep}-${role}-390.png`), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function signIn(role) {
  await page.context().clearCookies();
  await page.goto(new URL('/sign-in', baseURL).href);
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
  await page.getByLabel('Email address').fill(actors[role]);
  await page.getByLabel('Password', { exact: true }).fill(password);
  const signInButton = page.getByRole('button', { name: 'Sign in', exact: true });
  await assertTabReaches(signInButton, page.getByLabel('Password', { exact: true }));
  const signInResponse = page.waitForResponse((response) => response.url().endsWith('/api/auth/sign-in/email'), { timeout: 15_000 });
  await signInButton.click();
  const response = await signInResponse;
  if (!response.ok()) throw new Error(`Sign in as ${role} failed with HTTP ${response.status()}.`);
  await page.getByRole('heading', { name: /Hello,/ }).waitFor({ timeout: 30_000 });
}

try {
  await signIn('owner');
  await page.goto(new URL('/claims', baseURL).href);
  await page.getByRole('heading', { name: 'Expense reports', exact: true }).waitFor();
  await expect(page.locator('body')).not.toContainText(/finance_review|manager_review|changes_requested/);
  const title = `Walkthrough ${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}`;
  const merchant = `Walkthrough Cafe ${title.slice(-8)}`;
  await page.getByRole('button', { name: 'New report', exact: true }).first().click();
  const reportTitle = page.getByLabel('New report title');
  await reportTitle.fill(title);
  const create = page.getByRole('button', { name: 'Create draft' });
  await assertTabReaches(create, reportTitle);
  await create.click();
  await page.getByRole('heading', { name: title }).waitFor();

  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Add an expense' });
  await page.getByLabel('Merchant').fill(merchant);
  await pickDay(page, drawer, 'expenseDate', '2026-11-20');
  await choose(page, drawer, 'Category', 'Synthetic meals');
  await page.getByLabel('Business purpose').fill('Team planning meeting');
  await page.getByLabel('Original amount', { exact: true }).fill('18.40');
  const addExpense = drawer.getByRole('button', { name: 'Add expense' });
  await assertTabReaches(addExpense, page.getByLabel('Notes'));
  await addExpense.click();
  await page.getByRole('heading', { name: /Walkthrough Cafe/ }).waitFor();

  const receiptDensity = 72 + Math.floor(Math.random() * 9000);
  const receipt = await sharp(await readFile(resolve('tests/fixtures/coffee.png'))).withMetadata({ density: receiptDensity }).png().toBuffer();
  await choose(page, page.getByRole('dialog'), 'Date format on receipts', 'Day / month / year');
  await page.locator('input[type="file"][aria-label="Add a receipt"]').setInputFiles({ name: 'walkthrough-receipt.png', mimeType: 'image/png', buffer: receipt });
  await page.getByText('Receipt saved.', { exact: false }).waitFor();
  const submit = page.getByRole('button', { name: 'Submit for approval' });
  await expect(page.getByRole('button', { name: 'Choose a file' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(submit).toBeEnabled();
  await expect(submit).toHaveCSS('background-color', 'rgb(37, 99, 235)');
  await assertTabReaches(submit);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-page-heading]').getByText('Submitted', { exact: true })).toBeVisible();
  await capture('01', '02', 'owner');

  await signIn('manager');
  await page.goto(new URL('/claims', baseURL).href);
  await page.getByRole('link', { name: title, exact: true }).click();
  await page.getByRole('button', { name: 'Start manager review' }).click();
  const managerApprove = page.getByRole('button', { name: 'Approve', exact: true });
  await assertTabReaches(managerApprove);
  await managerApprove.click();
  await expect(page.locator('[data-page-heading]').getByText('Finance review', { exact: true })).toBeVisible({ timeout: 20_000 });
  await capture('03', '04', 'manager');

  await signIn('finance');
  await page.goto(new URL('/claims', baseURL).href);
  await page.getByRole('link', { name: title, exact: true }).click();
  const financeApprove = page.getByRole('button', { name: 'Approve', exact: true });
  await assertTabReaches(financeApprove);
  await financeApprove.click();
  await expect(page.locator('[data-page-heading]').getByText('Approved', { exact: true })).toBeVisible({ timeout: 20_000 });
  const exportButton = page.getByRole('button', { name: 'Export approved reports' });
  await assertTabReaches(exportButton);
  await exportButton.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
  const exported = page.getByRole('region', { name: 'Exports of this report' });
  await expect(exported).toBeVisible();
  const csvDownload = page.waitForEvent('download', { predicate: (download) => download.suggestedFilename().endsWith('.csv') });
  await exported.getByRole('button', { name: /^More for export/ }).click();
  await page.getByRole('menuitem', { name: 'Download CSV' }).click();
  await csvDownload;
  await expect(page.getByRole('menu')).toHaveCount(0);
  const pdfDownload = page.waitForEvent('download', { predicate: (download) => download.suggestedFilename().endsWith('.pdf') });
  await exported.getByRole('button', { name: /^More for export/ }).click();
  await page.getByRole('menuitem', { name: 'Download PDF' }).click();
  await pdfDownload;
  await capture('05', '06', 'finance-export');

  await signIn('admin');
  await page.goto(new URL('/settings?section=general', baseURL).href);
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  const editName = page.getByRole('button', { name: 'Edit company name' });
  await assertTabReaches(editName);
  await editName.click();
  await expect(page.getByRole('textbox', { name: 'Company name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editName).toBeFocused();
  await capture('07', '08', 'admin');
  for (const filename of [
    '01-owner-desktop.png', '02-owner-390.png', '03-manager-desktop.png', '04-manager-390.png',
    '05-finance-export-desktop.png', '06-finance-export-390.png', '07-admin-desktop.png', '08-admin-390.png',
  ]) {
    await copyFile(resolve(stagingDir, filename), resolve(outputDir, filename));
  }
  console.log(`Walkthrough passed. Screenshots saved in ${outputDir}`);
} finally {
  await browser.close();
  await rm(stagingDir, { recursive: true, force: true });
}
