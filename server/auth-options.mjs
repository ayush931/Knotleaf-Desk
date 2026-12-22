import { betterAuth } from 'better-auth';
import { createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { verifyJWT } from 'better-auth/crypto';
import { getMigrations } from 'better-auth/db/migration';
import { smtpSettings } from './smtp.mjs';

export function authConfiguration(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const baseURL = env.BETTER_AUTH_URL || env.NEXT_PUBLIC_APP_URL || (!production ? 'http://localhost:3000' : '');
  let validURL = false;
  try { const url = new URL(baseURL); validURL = url.origin === baseURL && (url.protocol === 'https:' || (!production && url.protocol === 'http:')); } catch {}
  const enabled = validURL && (!production || (!!env.DATABASE_URL && (env.BETTER_AUTH_SECRET?.length || 0) >= 32));
  return { enabled, baseURL, google: enabled && !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET };
}

/** Anyone can register someone else's address, so opening the emailed link proves nothing by itself.
 * It counts only in a browser already signed in to the account being confirmed. */
const requireOwnSession = createAuthMiddleware(async ctx => {
  if (ctx.path !== '/verify-email') return;
  const token = await verifyJWT(ctx.query?.token, ctx.context.secret), email = token?.email;
  // Changing an address is not offered, so a token that asks for it is never ours.
  if (typeof email === 'string' && !('updateTo' in token) && !('requestType' in token)) {
    const session = await getSessionFromCtx(ctx, { disableCookieCache: true });
    if (session?.user.email.toLowerCase() === email.toLowerCase()) return;
  }
  // One answer for every refusal, so it does not show which accounts exist.
  throw ctx.redirect(new URL('/confirm-email', ctx.context.options.baseURL).href);
});

export function createConfiguredDeskAuth(env, database, secret, close) {
  const config = authConfiguration(env);
  const options = {
    appName: 'Knotleaf Desk',
    baseURL: config.baseURL,
    secret,
    database,
    trustedOrigins: [config.baseURL],
    emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128 },
    // Only invitations need a verified address, so existing password accounts can still sign in without one.
    ...(smtpSettings(env) ? { emailVerification: {
      sendOnSignUp: false, sendOnSignIn: false, expiresIn: 60 * 60,
      sendVerificationEmail: async data => { const { sendVerificationEmail } = await import('./verification-email.mjs'); await sendVerificationEmail(data, env); },
    } } : {}),
    hooks: { before: requireOwnSession },
    // The public route accepts signed-out requests. /api/rooms/invite sends instead, with its own limits.
    disabledPaths: ['/send-verification-email'],
    socialProviders: config.google ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } } : {},
    // An unverified password account must never silently merge with Google identity.
    account: { modelName: 'knotleaf_auth_account', accountLinking: { enabled: false } },
    user: { modelName: 'knotleaf_auth_user' },
    session: { modelName: 'knotleaf_auth_session', expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    verification: { modelName: 'knotleaf_auth_verification' },
    rateLimit: { enabled: true, storage: 'database', modelName: 'knotleaf_auth_rate_limit', window: 60, max: 60, customRules: {
      '/sign-in/email': { window: 60, max: 5 },
      '/sign-up/email': { window: 60, max: 3 },
      '/sign-in/social': { window: 60, max: 5 },
    } },
  };
  const migrate = async () => { const { runMigrations } = await getMigrations(options); await runMigrations(); };
  const auth = betterAuth(options);
  return { auth, migrate, close };
}