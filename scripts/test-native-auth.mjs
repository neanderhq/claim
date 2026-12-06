import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const require = createRequire(import.meta.url);
async function unusedPort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

export async function startAuthEmulator() {
  const directory = await mkdtemp(join(tmpdir(), 'claim-auth-'));
  const [authPort, hubPort, loggingPort] = await Promise.all([unusedPort(), unusedPort(), unusedPort()]);
  const projectId = 'demo-claim-' + randomUUID().slice(0, 8);
  const configFile = join(directory, 'firebase.json');
  await writeFile(configFile, JSON.stringify({ emulators: {
    auth: { host: '127.0.0.1', port: authPort }, hub: { host: '127.0.0.1', port: hubPort },
    logging: { host: '127.0.0.1', port: loggingPort }, ui: { enabled: false }, singleProjectMode: true,
  } }));
  const logPath = join(directory, 'emulator.log');
  const log = await open(logPath, 'wx+', 0o600);
  const child = spawn(process.execPath, [require.resolve('firebase-tools/lib/bin/firebase.js'), 'emulators:start',
    '--only', 'auth', '--project', projectId, '--config', configFile], {
    cwd: directory, env: { ...process.env, CI: 'true', FIREBASE_CLI_DISABLE_UPDATE_CHECK: 'true' },
    stdio: ['ignore', log.fd, log.fd],
  });
  const endpoint = '127.0.0.1:' + authPort;
  const previousEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  let admin;
  async function close() {
    if (admin) await deleteApp(admin);
    if (previousEmulator === undefined) delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    else process.env.FIREBASE_AUTH_EMULATOR_HOST = previousEmulator;
    if (child.exitCode === null) { child.kill('SIGINT'); await once(child, 'exit'); }
    await log.close();
    await rm(directory, { recursive: true, force: true });
  }
  try {
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child.exitCode !== null) {
        const { size } = await log.stat();
        const tail = Buffer.alloc(Math.min(size, 2500));
        const { bytesRead } = await log.read(tail, 0, tail.length, size - tail.length);
        throw new Error('Firebase Auth emulator exited: ' + tail.toString('utf8', 0, bytesRead));
      }
      try {
        if ((await fetch(`http://${endpoint}/emulator/v1/projects/${projectId}/config`)).ok) { ready = true; break; }
      } catch {}
      await delay(250);
    }
    assert.ok(ready, 'Official Firebase Auth emulator did not start');
    process.env.FIREBASE_AUTH_EMULATOR_HOST = endpoint;
    admin = initializeApp({ projectId }, projectId);
    const manager = getAuth(admin).tenantManager();
    const config = await manager.createTenant({
      displayName: 'Claim test workspace', emailSignInConfig: { enabled: true, passwordRequired: true },
    });
    const second = await manager.createTenant({
      displayName: 'Claim isolated tenant', emailSignInConfig: { enabled: true, passwordRequired: true },
    });
    const environment = {
      NEANDER_AUTH_PROJECT_ID: projectId, NEANDER_AUTH_TENANT_ID: config.tenantId,
      NEANDER_AUTH_API_KEY: 'claim-fixture-key', NEANDER_AUTH_DOMAIN: projectId + '.firebaseapp.com',
      NEANDER_AUTH_PROVIDERS: '["password"]',
      FIREBASE_AUTH_EMULATOR_HOST: endpoint,
    };
    return { environment, auth: manager.authForTenant(config.tenantId), otherAuth: manager.authForTenant(second.tenantId),
      containerEnvironment: { ...environment, FIREBASE_AUTH_EMULATOR_HOST: (process.platform === 'darwin'
        ? 'host.docker.internal:' + authPort : endpoint) }, close };
  } catch (error) {
    await close();
    throw error;
  }
}
