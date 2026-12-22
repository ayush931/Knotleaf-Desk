import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createEmailVerificationToken } from 'better-auth/api';
import { signJWT } from 'better-auth/crypto';
import { authConfiguration } from '../server/auth.mjs';
import { createLocalDeskAuth as createDeskAuth } from '../server/auth-local.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-auth-'));
const env = { NODE_ENV: 'test', AUTH_DATA_DIR: directory, BETTER_AUTH_URL: 'http://localhost:3000', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' };
// An in-process mail server: nothing leaves this machine.
let refuseMail = false;
const mail = [], smtp = net.createServer(socket => {
  let text = '', data = false; socket.on('error', () => {}); socket.write('220 test\r\n');
  socket.on('data', chunk => { text += chunk; if (data) { if (!text.endsWith('\r\n.\r\n')) return; mail.push(text); data = false; text = ''; socket.write('250 ok\r\n'); return; }
    if (!text.endsWith('\r\n')) return; data = /^DATA/i.test(text); const refused = refuseMail && /^RCPT/i.test(text); text = ''; socket.write(refused ? '550 no\r\n' : data ? '354 go\r\n' : '250 ok\r\n'); });
});
await new Promise(resolve => smtp.listen(0, '127.0.0.1', resolve));
Object.assign(env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_FROM: 'desk@example.com' });
let instance;
try {
  assert.equal(authConfiguration({ NODE_ENV: 'production' }).enabled, false);
  assert.equal(authConfiguration({ NODE_ENV: 'production', DATABASE_URL: 'postgres://example', BETTER_AUTH_URL: 'http://example.com', BETTER_AUTH_SECRET: 'x'.repeat(48) }).enabled, false);
  instance = await createDeskAuth(env);
  const request = (endpoint, body, cookie, origin = env.BETTER_AUTH_URL) => instance.auth.handler(new Request(`${env.BETTER_AUTH_URL}/api/auth/${endpoint}`, {
    method: body ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json', 'x-forwarded-for': '127.0.0.1', ...(cookie ? { Cookie: cookie } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const credentials = { name: 'Test Person', email: 'person@example.com', password: 'a long test passphrase' };
  assert.equal((await request('get-session')).status, 200);
  assert.equal(await (await request('get-session')).json(), null);
  assert.equal((await request('sign-up/email', { ...credentials, password: 'short' })).status, 400);
  assert.equal((await request('sign-up/email', credentials, undefined, 'https://evil.example')).status, 403);
  const signup = await request('sign-up/email', credentials);
  assert.equal(signup.status, 200, await signup.clone().text());
  const cookies = signup.headers.getSetCookie();
  assert.ok(cookies.some(cookie => /httponly/i.test(cookie) && /samesite=lax/i.test(cookie)));
  const cookie = cookies.map(value => value.split(';')[0]).join('; ');
  const publicUser = await signup.json();
  assert.equal(publicUser.user.email, credentials.email);
  assert.ok(!JSON.stringify(publicUser).includes('password'));
  const session = await (await request('get-session', undefined, cookie)).json();
  assert.equal(session.user.email, credentials.email);
  const wrong = await request('sign-in/email', { email: credentials.email, password: 'incorrect passphrase' });
  assert.equal(wrong.status, 401);
  const missing = await request('sign-in/email', { email: 'missing@example.com', password: 'incorrect passphrase' });
  assert.equal(missing.status, 401);
  assert.equal((await wrong.json()).message, (await missing.json()).message);
  const signin = await request('sign-in/email', credentials);
  assert.equal(signin.status, 200);
  const persistedCookie = signin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  // Verification is optional for signing in, never sent by itself, and sent only for the signed-in address.
  assert.equal((await signin.clone().json()).user.emailVerified, false); assert.equal(mail.length, 0);
  assert.equal((await request('send-verification-email', { email: credentials.email })).status, 404);
  const headers = new Headers({ Cookie: persistedCookie });
  await assert.rejects(instance.auth.api.sendVerificationEmail({ headers, body: { email: 'victim@example.com', callbackURL: '/r/code' } }));
  refuseMail = true; await assert.rejects(instance.auth.api.sendVerificationEmail({ headers, body: { email: credentials.email, callbackURL: '/r/code' } })); refuseMail = false;
  await instance.auth.api.sendVerificationEmail({ headers, body: { email: credentials.email, callbackURL: '/r/code' } });
  assert.equal(mail.length, 1); assert.match(mail[0], /^To: person@example\.com\r$/m);
  const link = mail[0].replace(/=\r\n/g, '').replace(/=3D/g, '=').match(/^http:\/\/localhost:3000\/api\/auth\/(verify-email\S+)\r$/m)[1];
  // Only the account's own session can use the link. Every refusal looks the same.
  const isVerified = async () => (await (await request('get-session', undefined, persistedCookie)).json()).user.emailVerified;
  const refuse = async (label, target, session) => {
    const response = await request(target, undefined, session);
    assert.equal(response.status, 302, label); assert.equal(response.headers.get('location'), 'http://localhost:3000/confirm-email', label); assert.equal(await isVerified(), false, label);
  };
  const stranger = await request('sign-up/email', { ...credentials, email: 'stranger@example.com' });
  const strangerCookie = stranger.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const { secret } = await instance.auth.$context, linkFor = token => `verify-email?token=${token}&callbackURL=%2Fr%2Fcode`;
  await refuse('signed out', link); await refuse('another account', link, strangerCookie);
  await refuse('unknown account', linkFor(await createEmailVerificationToken(secret, 'nobody@example.com')), persistedCookie);
  await refuse('expired', linkFor(await createEmailVerificationToken(secret, credentials.email, undefined, -60)), persistedCookie);
  await refuse('wrong key', linkFor(await createEmailVerificationToken('x'.repeat(48), credentials.email)), persistedCookie);
  await refuse('tampered', link.replace(/token=[^.]+\.[^.]+/, value => `${value}A`), persistedCookie);
  await refuse('no token', 'verify-email', persistedCookie);
  await refuse('updateTo', linkFor(await createEmailVerificationToken(secret, credentials.email, 'new@example.com')), persistedCookie);
  await refuse('requestType', linkFor(await signJWT({ email: credentials.email, requestType: 'change-email-verification' }, secret)), persistedCookie);
  assert.equal((await (await request('get-session', undefined, persistedCookie)).json()).user.email, credentials.email);
  const verified = await request(linkFor(await createEmailVerificationToken(secret, credentials.email.toUpperCase())), undefined, persistedCookie);
  assert.equal(verified.status, 302); assert.equal(verified.headers.get('location'), '/r/code');
  assert.equal((await (await request('get-session', undefined, persistedCookie)).json()).user.emailVerified, true);
  assert.equal((await request('sign-out', {}, cookie)).status, 200);
  assert.equal(await (await request('get-session', undefined, cookie)).json(), null);
  const social = await request('sign-in/social', { provider: 'google', callbackURL: '/canvas/board?call=1', errorCallbackURL: '/?auth_error=google', disableRedirect: true });
  assert.equal(social.status, 200, await social.clone().text());
  const redirect = new URL((await social.json()).url);
  assert.equal(redirect.origin, 'https://accounts.google.com');
  assert.equal(redirect.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/callback/google');
  assert.ok(redirect.searchParams.get('state'));
  assert.ok(redirect.searchParams.get('code_challenge'));
  assert.equal((await request('sign-in/social', { provider: 'google', callbackURL: 'https://evil.example', disableRedirect: true })).status, 403);
  // Enforced in development as well as production.
  let throttled = false;
  for (let i = 0; i < 6; i++) if ((await request('sign-in/email', { email: credentials.email, password: 'wrong password' })).status === 429) throttled = true;
  assert.ok(throttled);
  await instance.close();
  instance = await createDeskAuth(env);
  const again = await request('sign-in/email', credentials);
  // Rate limits, accounts and secrets persist across restarts.
  assert.equal(again.status, 429);
  assert.equal((await (await request('get-session', undefined, persistedCookie)).json()).user.email, credentials.email);
  const contents = await readFile(path.join(directory, 'accounts.sqlite'));
  assert.ok(!contents.includes(Buffer.from(credentials.password)));
  console.log('Auth checks passed: signup, validation, origin protection, credential errors, optional email verification, session/revocation, Google state/PKCE/return URL, durable rate limits and password hashing.');
} finally {
  await instance?.close();
  smtp.close();
  await rm(directory, { recursive: true, force: true });
}
