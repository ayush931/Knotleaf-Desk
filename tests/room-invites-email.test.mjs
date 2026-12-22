import { test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import nodemailer from 'nodemailer';
import { createRoomStore } from '../server/database.mjs';
import { hostRoomStore, shareRoomStore } from '../server/shared-room-store.mjs';
import { issueHostAccess } from '../server/host-access.mjs';
import { renderInviteEmail } from '../server/invite-email.mjs';
import { createMemoryInviteCounter, INVITE_LIMITS, inviteWindows } from '../server/invite-limits.mjs';
import { deliverInvites, smtpSettings } from '../server/invite-mailer.mjs';
import { handleInvite, inviteStatus } from '../server/room-invites.ts';
import { INVITE_NOTE_LIMIT, isInviteAddress, parseInviteAddresses } from '../lib/inviteRules.ts';
import { ROOM_LIFETIME_MS } from '../lib/roomExpiry.mjs';
import { shortRoomCode } from '../lib/shortRoomCode.ts';

const base = 'https://desk.example', env = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_USER: 'desk@example.com', SMTP_PASS: 'smtp-secret' };
const createdAt = Date.UTC(2026, 11, 22, 14, 5), realNow = Date.now, realError = console.error;
let directory, store, id, host, user, sent, logged;
beforeEach(async () => {
  Date.now = () => createdAt + 1000;
  directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-invites-')); store = createRoomStore('', directory);
  id = crypto.randomUUID(); host = issueHostAccess(); sent = []; logged = [];
  user = { id: crypto.randomUUID(), name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true };
  await store.create(id, 'Lesson plan · shared', 'state', { title: 'Lesson plan', elements: [], markdownNotes: '' }, null, createdAt, host.hash);
  console.error = (...args) => logged.push(JSON.stringify(args));
});
afterEach(async () => { Date.now = realNow; console.error = realError; await rm(directory, { recursive: true, force: true }); });

/** Real nodemailer composition through jsonTransport: nothing touches the network. */
const stub = (respond = () => {}) => () => {
  const json = nodemailer.createTransport({ jsonTransport: true });
  return { async sendMail(message) { respond(message); const info = await json.sendMail(message); sent.push({ envelope: info.envelope, ...JSON.parse(info.message) }); return info; }, close() {} };
};
const dependencies = overrides => ({ allowedOrigins: new Set([base]), baseURL: base, accounts: true, getUser: async () => user, store, env, createTransport: stub(), ...overrides });
const post = async (body, overrides = {}, headers = {}) => {
  const response = await handleInvite(new Request(`${base}/api/rooms/invite`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify({ action: 'send', kind: 'invite', roomId: id, hostToken: host.token, recipients: ['grace@example.com'], ...body }) }), dependencies(overrides));
  return { status: response.status, headers: response.headers, ...await response.json() };
};
const fault = (code, extra = {}) => Object.assign(new Error('535 desk@example.com smtp-secret refused'), { code, ...extra });

test('invite and reminder emails state who, what, where and the exact last day', () => {
  const input = { senderName: 'Ada', senderEmail: 'ada@example.com', boardTitle: 'Plan', note: 'See you\nthere', url: `${base}/r/code`, expiresAt: createdAt + ROOM_LIFETIME_MS };
  const invite = renderInviteEmail({ ...input, kind: 'invite' }), reminder = renderInviteEmail({ ...input, kind: 'reminder' });
  expect(invite.subject).toBe('Ada invited you to “Plan”'); expect(reminder.subject).toBe('Reminder: Ada invited you to “Plan”');
  expect(reminder.html).toContain('Your invitation is still open'); expect(invite.html).not.toContain('still open');
  for (const email of [invite, reminder]) {
    for (const body of [email.html, email.text]) {
      expect(body).toContain('This link stays active until 22 December 2027 at 14:05 UTC, 365 days after it was created, even if you haven’t opened it yet.');
      for (const phrase of ['ada@example.com', '“Plan”', 'Open the board', `${base}/r/code`, 'Anyone with this link can join', 'You received this email because Ada']) expect(body).toContain(phrase);
    }
    expect(email.text).toContain('See you\nthere'); expect(email.html).toContain('See you<br>there');
    expect(email.html).not.toMatch(/<(?:script|img|link|style|iframe|form)\b|url\(|@import/i);
    expect([...email.html.matchAll(/(?:href|src)="([^"]*)"/g)].map(match => match[1])).toEqual([`${base}/r/code`, `${base}/r/code`]);
    expect(email.html.match(/<a /g)).toHaveLength(email.html.match(/target="_blank"/g).length);
  }
});
test('every user-supplied value is escaped and cannot break out of a header', () => {
  const attack = `<img src=x onerror="a('b')">&`, email = renderInviteEmail({ kind: 'invite', senderName: `Ada\r\nBcc: victim@example.com\u202e`, senderEmail: '"><b>@x', boardTitle: attack, note: attack, url: `${base}/r/code`, expiresAt: createdAt });
  expect(email.html).not.toContain('<img'); expect(email.html).not.toContain('<b>');
  expect(email.html).toContain('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  expect(email.subject).not.toMatch(/[\r\n\u202e]/); expect(email.subject).toStartWith('Ada Bcc: victim@example.com invited you');
  const long = renderInviteEmail({ kind: 'invite', senderName: 'n'.repeat(500), boardTitle: '🌿'.repeat(500), url: base, expiresAt: createdAt });
  expect([...long.subject].length).toBeLessThan(190); expect(long.subject.isWellFormed()).toBe(true);
});
test('addresses are strictly validated and de-duplicated', () => {
  for (const good of ['a@example.com', "o'neil+tag@mail.example.co.uk", 'x@xn--bcher-kva.example']) expect(isInviteAddress(good)).toBe(true);
  for (const bad of ['', 'a', 'a@b', 'a@@b.com', '.a@b.com', 'a..b@c.com', 'a@-b.com', 'a@b.com\r\nBcc: c@d.com', 'a@b.com\n', 'A <a@b.com>', '"a b"@c.com', 'a@b.com,c@d.com', 'a%b.com@relay.com', 'a(x)@b.com', 'é@b.com', `${'a'.repeat(65)}@b.com`, `a@${'b.'.repeat(130)}com`, 7, null, { address: 'a@b.com' }]) expect(isInviteAddress(bad)).toBe(false);
  expect(parseInviteAddresses('a@b.com, A@B.com;c@d.com\n nope ')).toEqual({ emails: ['a@b.com', 'c@d.com'], invalid: ['nope'] });
});

test('the host sends one private message per person with a server-built link and date', async () => {
  const result = await post({ recipients: ['grace@example.com', 'GRACE@example.com', 'alan@example.com'], note: 'Bring ideas', url: 'https://evil.example', expiresAt: '2099-01-01', boardTitle: 'Forged' });
  expect(result.status).toBe(200); expect(result.results).toEqual([{ email: 'grace@example.com', status: 'sent' }, { email: 'alan@example.com', status: 'sent' }]);
  expect(sent.map(message => message.envelope.to)).toEqual([['grace@example.com'], ['alan@example.com']]);
  for (const [message, other] of [[sent[0], 'alan@'], [sent[1], 'grace@']]) {
    expect(JSON.stringify(message)).not.toContain(other); expect(message.cc ?? message.bcc).toBeUndefined();
    expect(message.from).toEqual({ address: 'desk@example.com', name: 'Knotleaf Desk' }); expect(message.replyTo).toEqual([{ address: 'ada@example.com', name: 'Ada Lovelace' }]);
    expect(message.subject).toBe('Ada Lovelace invited you to “Lesson plan”');
    for (const body of [message.html, message.text]) { expect(body).toContain(`${base}/r/${shortRoomCode(id)}`); expect(body).toContain('22 December 2027 at 14:05 UTC'); expect(body).toContain('Bring ideas'); }
    expect(JSON.stringify(message)).not.toMatch(/evil|2099|Forged/); expect(JSON.stringify(message)).not.toContain(host.token);
  }
});
test('the preview is exactly what is sent and sends nothing', async () => {
  const preview = await post({ action: 'preview', kind: 'reminder', note: 'Hi' });
  expect(preview.status).toBe(200); expect(sent).toEqual([]);
  await post({ kind: 'reminder', note: 'Hi' });
  expect([sent[0].subject, sent[0].html]).toEqual([preview.subject, preview.html]);
});
test('an unverified account address is neither shown nor used for replies', async () => {
  user.emailVerified = false; await post({});
  expect(JSON.stringify(sent[0])).not.toContain('ada@example.com'); expect(sent[0].text).toContain('Ada Lovelace');
});
test('every authorization failure is refused before anything is sent', async () => {
  const other = crypto.randomUUID(), foreign = issueHostAccess();
  await store.create(other, 'Other', '', { title: 'Other', elements: [], markdownNotes: '' }, null, createdAt, foreign.hash);
  for (const action of ['preview', 'send']) {
    expect(await post({ action }, {}, { Origin: 'https://evil.example' })).toMatchObject({ status: 403, code: 'ORIGIN' });
    expect(await post({ action }, { getUser: async () => null })).toMatchObject({ status: 401, code: 'SIGNED_OUT' });
    expect(await post({ action }, { getUser: async () => { throw new Error('db'); } })).toMatchObject({ status: 503, code: 'ACCOUNTS_UNAVAILABLE' });
    expect(await post({ action }, { accounts: false })).toMatchObject({ status: 503, code: 'ACCOUNTS_UNAVAILABLE' });
    expect(await post({ action }, { store: null })).toMatchObject({ status: 503, code: 'UNSUPPORTED' });
    for (const hostToken of [undefined, '', 'a'.repeat(64), foreign.token, host.hash, { length: 64 }]) expect(await post({ action, hostToken })).toMatchObject({ status: 403, code: 'NOT_HOST' });
    expect(await post({ action, roomId: other })).toMatchObject({ status: 403, code: 'NOT_HOST' });
  }
  expect(await post({}, { env: {} })).toMatchObject({ status: 503, code: 'EMAIL_UNAVAILABLE' });
  Date.now = () => createdAt + ROOM_LIFETIME_MS; expect(await post({})).toMatchObject({ status: 410, code: 'EXPIRED' });
  expect(sent).toEqual([]);
  const missing = await handleInvite(new Request(`${base}/api/rooms/invite`, { method: 'POST', body: '{}' }), dependencies()); expect(missing.status).toBe(403);
});
test('malformed requests are rejected', async () => {
  for (const body of [{ action: 'x' }, { kind: 'x' }, { roomId: 'x' }, { note: 7 }, { recipients: [] }, { recipients: 'a@b.com' }, { recipients: [7] }, { recipients: ['a@b.com', 'a@b.com\r\nBcc: c@d.com'] }, { note: 'n'.repeat(INVITE_NOTE_LIMIT + 1) }, { recipients: Array.from({ length: 11 }, (_, n) => `p${n}@example.com`) }]) expect((await post(body)).status).toBe(400);
  expect((await post('null')).status).toBe(400); expect((await post('{')).status).toBe(400); expect((await post('x'.repeat(20001))).status).toBe(413);
  expect(sent).toEqual([]);
});
test('failures are reported per person without exposing the mail server', async () => {
  const result = await post({ recipients: ['ok@example.com', 'typo@example.com', 'big@example.com'] }, { createTransport: stub(message => {
    if (message.to.address === 'typo@example.com') throw fault('EENVELOPE', { command: 'RCPT TO', responseCode: 550 });
    if (message.to.address === 'big@example.com') throw fault('EMESSAGE');
  }) });
  expect(result.results.map(item => item.status)).toEqual(['sent', 'rejected', 'failed']);
  expect(JSON.stringify([result, logged])).not.toMatch(/smtp-secret|535/); expect(logged.join()).not.toContain('@'); expect(logged).toHaveLength(2);
});
test('a broken mail server stops the batch early and a slow one cannot outlive the request', async () => {
  const people = Array.from({ length: 10 }, (_, n) => `p${n}@example.com`), email = { subject: 's', html: 'h', text: 't' };
  const run = async (error, extra) => { let attempts = 0, closed = 0; const results = await deliverInvites({ from: 'desk@example.com', email, recipients: people, transport: { sendMail: async () => { attempts++; return error ? Promise.reject(error) : new Promise(() => {}); }, close: () => closed++ }, ...extra }); expect(closed).toBe(1); return { attempts, statuses: [...new Set(results.map(item => item.status))] }; };
  expect(await run(fault('EAUTH'))).toEqual({ attempts: 3, statuses: ['failed'] });
  expect(await run(fault('ESOCKET', { originalCode: 'ECONNREFUSED' }))).toEqual({ attempts: 3, statuses: ['failed'] });
  expect(await run(fault('ETIMEDOUT', { timeoutType: 'SOCKET_TIMEOUT' }))).toEqual({ attempts: 3, statuses: ['unconfirmed', 'failed'] });
  expect(await run(null, { deadlineMs: 20 })).toEqual({ attempts: 3, statuses: ['unconfirmed', 'failed'] });
});
test('SMTP settings need a usable sender and never fall back to plain text remotely', () => {
  expect(smtpSettings(env)).toMatchObject({ from: { name: 'Knotleaf Desk', address: 'desk@example.com' }, transport: { port: 587, secure: false, requireTLS: true, disableFileAccess: true, disableUrlAccess: true, connectionTimeout: 10000 } });
  expect(smtpSettings({ ...env, SMTP_PORT: '465' }).transport).toMatchObject({ secure: true, requireTLS: false });
  expect(smtpSettings({ SMTP_HOST: 'localhost', SMTP_PORT: '1025', SMTP_FROM: 'a@example.com' }).transport.requireTLS).toBe(false);
  expect(smtpSettings({ ...env, SMTP_USER: 'apikey', SMTP_FROM: 'Desk Team <hello@example.com>' }).from).toEqual({ name: 'Desk Team', address: 'hello@example.com' });
  for (const broken of [{}, { ...env, SMTP_HOST: '' }, { ...env, SMTP_PASS: '' }, { ...env, SMTP_USER: 'apikey' }, { ...env, SMTP_PORT: 'x' }, { ...env, SMTP_FROM: 'a@b.com\r\nBcc: c@d.com' }]) expect(smtpSettings(broken)).toBeNull();
});
test('limits count people, hold per account and per room, and reset with the window', async () => {
  const ten = Array.from({ length: 10 }, (_, n) => `p${n}@example.com`);
  store.reserveInvites = createMemoryInviteCounter();
  expect((await post({ recipients: ten })).status).toBe(200); expect((await post({ recipients: ten })).status).toBe(200);
  const refused = await post({}); expect(refused).toMatchObject({ status: 429, code: 'LIMIT' }); expect(refused.error).toContain('You have reached'); expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0); expect(sent).toHaveLength(20);
  for (let n = 0; n < 3; n++) { user = { ...user, id: `other-${n}` }; expect((await post({ recipients: ten })).status).toBe(200); }
  user = { ...user, id: 'last' }; expect((await post({})).error).toContain('This room has reached');
  Date.now = () => createdAt + 24 * 60 * 60 * 1000; expect((await post({})).status).toBe(200);
});
test('the site-wide limit holds across new accounts and new rooms', async () => {
  const reserve = createMemoryInviteCounter(), site = INVITE_LIMITS.find(item => item.scope === 'site').limit;
  let accepted = 0, refused;
  while (!(refused = await reserve(inviteWindows({ userId: `u${accepted}`, roomId: `r${accepted}` }), 10))) accepted += 10;
  expect([accepted, refused.scope]).toEqual([site, 'site']);
});
test('PostgreSQL reserves every window in one transaction and rolls back a refusal', async () => {
  const Original = pg.Pool, log = []; let refuseAt = Infinity, released = 0;
  const run = async (sql, values) => { log.push({ sql, values }); return { rows: [], rowCount: sql.startsWith('INSERT') && log.filter(item => item.sql.startsWith('INSERT')).length >= refuseAt ? 0 : 1 }; };
  pg.Pool = class { query = run; async connect() { return { query: run, release: () => released++ }; } async end() {} };
  const database = createRoomStore('postgres://test:test@localhost/test');
  try {
    await database.ready(); expect(log[0].sql).toContain('CREATE TABLE IF NOT EXISTS knotleaf_invite_counts'); log.length = 0;
    const windows = inviteWindows({ userId: 'u', roomId: id });
    expect(await database.reserveInvites(windows, 3)).toBeNull();
    expect(log.map(item => item.sql.split(' ')[0])).toEqual(['BEGIN', 'INSERT', 'INSERT', 'INSERT', 'INSERT', 'DELETE', 'COMMIT']);
    expect(log[1].values).toEqual([windows[0].key, new Date(windows[0].start), 3, 20]); expect(JSON.stringify(log)).not.toContain('@');
    log.length = 0; refuseAt = 3; expect(await database.reserveInvites(windows, 3)).toBe(windows[2]); expect(log.at(-1).sql).toBe('ROLLBACK'); expect(released).toBe(2);
  } finally { await database.close(); pg.Pool = Original; }
});
test('status reveals only whether email can be used, and proxy-only sites have no host store', async () => {
  const status = async overrides => (await inviteStatus(new Request(`${base}/api/rooms/invite`), dependencies(overrides))).json();
  expect(await status()).toEqual({ configured: true, accounts: true, supported: true, signedIn: true });
  expect(await status({ env: {}, store: null, getUser: async () => { throw new Error('down'); } })).toEqual({ configured: false, accounts: true, supported: false, signedIn: false });
  shareRoomStore(undefined); expect(hostRoomStore({})).toBeNull();
  shareRoomStore(store); expect(hostRoomStore({})).toBe(store); shareRoomStore(undefined);
});
