import { randomBytes, scrypt } from 'node:crypto';

const cost = 2 ** 17;
const blockSize = 8;
const keyLength = 32;
let hashing = false;
let waitingEnrollment: (() => void) | undefined;

type Enrollment = {
  uid: string;
  email: string;
  password: string;
  displayName: string;
  emailVerified?: boolean;
};

export class TenantPasswordEnrollmentError extends Error {
  constructor() {
    super('Managed password enrollment is unavailable.');
  }
}

export class TenantPasswordEnrollmentNotStarted extends TenantPasswordEnrollmentError {}

export async function withEnrollmentSlot<T>(priority: boolean, work: () => Promise<T>) {
  if (hashing) {
    if (!priority || waitingEnrollment) throw new TenantPasswordEnrollmentNotStarted();
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        waitingEnrollment = undefined;
        reject(new TenantPasswordEnrollmentNotStarted());
      }, 1500);
      waitingEnrollment = () => {
        clearTimeout(timeout);
        resolve();
      };
    });
  } else {
    hashing = true;
  }
  try {
    return await work();
  } finally {
    const next = waitingEnrollment;
    waitingEnrollment = undefined;
    if (next) next();
    else hashing = false;
  }
}

export async function importTenantPasswordUser(
  { projectId, tenantId }: { projectId: string; tenantId: string },
  { uid, email, password, displayName, emailVerified = false }: Enrollment,
  accessToken: () => Promise<string>,
  priority = false,
) {
  if (!/^[a-z0-9-]+$/.test(projectId) || !/^[A-Za-z0-9_-]+$/.test(tenantId) ||
      !uid || uid.length > 128 || password.length < 6 || password.length > 4096) {
    throw new TenantPasswordEnrollmentNotStarted();
  }

  // Standard scrypt uses 128 MiB per hash. Keep one active hash and give approved enrollment a bounded turn.
  const salt = randomBytes(16);
  const hash = await withEnrollmentSlot(priority, () => new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, { N: cost, r: blockSize, p: 1, maxmem: 256 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  })).catch(() => {throw new TenantPasswordEnrollmentNotStarted();});

  const endpoint = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/tenants/${tenantId}/accounts:batchCreate`;
  const token = await Promise.resolve().then(accessToken).catch(() => '');
  if (!token) throw new TenantPasswordEnrollmentNotStarted();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hashAlgorithm: 'STANDARD_SCRYPT',
        cpuMemCost: cost,
        blockSize,
        parallelization: 1,
        dkLen: keyLength,
        sanityCheck: true,
        allowOverwrite: false,
        users: [{ localId: uid, email, displayName, emailVerified,
          passwordHash: hash.toString('base64'), salt: salt.toString('base64') }],
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new TenantPasswordEnrollmentError();
    const result: unknown = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        ('error' in result && (!Array.isArray(result.error) || result.error.length))) {
      throw new TenantPasswordEnrollmentError();
    }
  } catch {
    // Provider messages can include account details.
    throw new TenantPasswordEnrollmentError();
  }
}
