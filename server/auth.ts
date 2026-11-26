import { createHash } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { database } from '../db/database';
import * as schema from '../db/schema';
import { queueEmail } from './email';
import { appOrigin } from './config';
function createAuth() {
  const origin = appOrigin();
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error('BETTER_AUTH_SECRET must contain at least 32 characters');
  return betterAuth({
    appName: 'Claim', baseURL: origin, secret,
    hooks: { before: createAuthMiddleware(async ctx => {
      if (ctx.path === '/change-password' && typeof ctx.body?.currentPassword === 'string' && ctx.body.currentPassword === ctx.body.newPassword) {
        throw new APIError('BAD_REQUEST',{message:'Choose a new password that differs from your current password.'});
      }
    }) },
    database: drizzleAdapter(database(), { provider: 'pg', schema, transaction: false }),
    trustedOrigins: [origin],
    emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128, revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        await queueEmail({ accountId:user.id, expiresAt:Date.now()+3600000, resetIdentifier:createHash('sha256').update(`reset-password:${token}`).digest('base64url'), to: user.email, subject: 'Reset your password · Claim', text: `Reset your Claim password (expires in one hour): ${origin}/reset-password?token=${encodeURIComponent(token)}` });
      }
    },
    emailVerification: { sendOnSignUp: true, sendVerificationEmail: async ({ user, url }) => { await queueEmail({ accountId:user.id, expiresAt:Date.now()+3600000, verification:true, to: user.email, subject: 'Verify your email · Claim', text: `Verify your email for Claim: ${url}` }); } },
    verification: { storeIdentifier: 'hashed' },
    session: { cookieCache: { enabled: false }, expiresIn: 60 * 60 * 24 * 7 },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 40, customRules: { '/sign-in/email': { window: 60, max: 5 }, '/sign-up/email': { window: 60, max: 5 }, '/request-password-reset': { window: 60, max: 3 } } },
    advanced: { useSecureCookies: origin.startsWith('https:'), defaultCookieAttributes: { sameSite: 'lax', httpOnly: true }, ipAddress: { ipAddressHeaders: [] } },
    logger: { disabled: true }
  });
}
// Each request resolves its transaction-bound database lazily.
export function auth() { return createAuth(); }
