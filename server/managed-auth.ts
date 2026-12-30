import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { appOrigin } from './config';
import { HttpError } from './http';
import { importTenantPasswordUser, withEnrollmentSlot } from './tenant-password-enrollment';

const invalidCredentials = 'The email or password is wrong. Check both and try again, or reset your password.';

function configuration() {
  const projectId = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenantId = process.env.NEANDER_AUTH_TENANT_ID;
  const apiKey = process.env.NEANDER_AUTH_API_KEY;
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!projectId || !tenantId || !apiKey) throw new HttpError(503,'Neander Expense Management identity has not been provisioned.');
  if (emulator && (!['127.0.0.1','localhost'].includes(new URL(appOrigin()).hostname) ||
      !/^(127\.0\.0\.1|localhost|host\.docker\.internal):\d{1,5}$/.test(emulator))) {
    throw new HttpError(503,'Neander Expense Management identity has not been provisioned.');
  }
  return {projectId,tenantId,apiKey,emulator};
}

export function tenantAuth() {
  const {projectId,tenantId} = configuration();
  const name = 'claim:' + projectId;
  const app = getApps().find(instance => instance.name === name) ??
    initializeApp({projectId, credential:applicationDefault()},name);
  return getAuth(app).tenantManager().authForTenant(tenantId);
}

export async function enrollPassword(user: {uid: string; email: string; password: string; displayName: string; emailVerified?: boolean},priority=false) {
  const {projectId,tenantId,emulator} = configuration();
  if (emulator) {
    await withEnrollmentSlot(priority,()=>tenantAuth().createUser(user));
  } else {
    await importTenantPasswordUser({projectId,tenantId}, user, async () => {
      return (await applicationDefault().getAccessToken()).access_token;
    },priority);
  }
  return passwordSignIn(user.email, user.password);
}

export async function nativeUser(email: string) {
  try {return await tenantAuth().getUserByEmail(email);}
  catch(error) {
    if((error as {code?:string}).code==='auth/user-not-found')return null;
    throw error;
  }
}

export async function passwordSignIn(email: string, password: string) {
  const {tenantId,apiKey,emulator} = configuration();
  const endpoint = emulator ? `http://${emulator}/identitytoolkit.googleapis.com` : 'https://identitytoolkit.googleapis.com';
  const response = await fetch(`${endpoint}/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({tenantId,email,password,returnSecureToken:true}),signal:AbortSignal.timeout(8000),
  });
  const payload = await response.json();
  if (!response.ok) {
    const reason=String(payload.error?.message).split(' : ')[0];
    if (['EMAIL_NOT_FOUND','INVALID_PASSWORD','INVALID_LOGIN_CREDENTIALS','USER_DISABLED'].includes(reason)) {
      throw new HttpError(401,invalidCredentials);
    }
    if(reason==='TOO_MANY_ATTEMPTS_TRY_LATER')throw new HttpError(429,'Too many sign-in attempts. Try again shortly.');
    throw new HttpError(503,'Neander Expense Management identity is temporarily unavailable.');
  }
  if(typeof payload.idToken!=='string')throw new HttpError(503,'Neander Expense Management identity is temporarily unavailable.');
  const claims=await tenantAuth().verifyIdToken(payload.idToken,true);
  if(claims.email?.toLowerCase()!==email)throw new HttpError(401,invalidCredentials);
  return claims;
}
