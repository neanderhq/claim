import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';
import { freePort, waitReady } from './test-server.mjs';
import { auditMobileInputs } from './mobile-input-audit.mjs';

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  env: { ...process.env, NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' },
  stdio: ['ignore', 'inherit', 'inherit'],
});
let browser;
try {
  await waitReady(origin, () => server.exitCode !== null);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await auditMobileInputs(page, origin);
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
