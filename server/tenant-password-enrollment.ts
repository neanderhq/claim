import { randomBytes, scrypt } from 'node:crypto';

const cost = 2 ** 17;
const blockSize = 8;
const keyLength = 32;
let hashing = false;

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

export async function importTenantPasswordUser(
  { projectId, tenantId }: { projectId: string; tenantId: string },
  { uid, email, password, displayName, emailVerified = false }: Enrollment,
  accessToken: () => Promise<string>,
) {
  if (!/^[a-z0-9-]+$/.test(projectId) || !/^[A-Za-z0-9_-]+$/.test(tenantId) ||
      !uid || uid.length > 128 || password.length < 6 || password.length > 4096) {
    throw new Error('Invalid managed password enrollment.');
  }

  // Standard scrypt uses 128 MiB per hash. Bound concurrent work in this server.
  if (hashing) throw new Error('Managed password enrollment is busy. Try again.');
  const salt = randomBytes(16);
  hashing = true;
  let hash: Buffer;
  try {
    hash = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, keyLength, { N: cost, r: blockSize, p: 1, maxmem: 256 * 1024 * 1024 },
        (error, key) => error ? reject(error) : resolve(key));
    });
  } finally {
    hashing = false;
  }

  const endpoint = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/tenants/${tenantId}/accounts:batchCreate`;
  try {
    const token = await accessToken();
    if (!token) throw new TenantPasswordEnrollmentError();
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
