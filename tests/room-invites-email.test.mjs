import { test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import nodemailer from 'nodemailer';
import { createRoomStore } from '../server/database.mjs';
import { hostRoomStore, shareRoomStore } from '../server/shared-room-store.mjs';
import { issueHostAccess } from '../server/host-access.mjs';
import { renderInviteEmail } from '../server/invite-email.mjs';
import { createMemoryInviteCounter, INVITE_LIMITS, inviteWindows, recipientKey } from '../server/invite-limits.mjs';
import { createMailTransport, deliverMail } from '../server/mailer.mjs';
import { smtpSettings } from '../server/smtp.mjs';
import { renderVerificationEmail } from '../server/verification-email.mjs';
import { containsLink, isEmailAddress, neutralizeLinks } from '../lib/emailRules.mjs';
import { handleInvite, inviteStatus } from '../server/room-invites.ts';
import { INVITE_NOTE_LIMIT, parseInviteAddresses } from '../lib/inviteRules.ts';
import { ROOM_LIFETIME_MS } from '../lib/roomExpiry.mjs';
import { shortRoomCode } from '../lib/shortRoomCode.ts';

const base = 'https://desk.example', env = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_USER: 'desk@example.com', SMTP_PASS: 'smtp-secret' };
const createdAt = Date.UTC(2026, 11, 22, 14, 5), realNow = Date.now, realError = console.error;
const secret = 'test-secret-'.repeat(5);
let directory, store, id, host, user, sent, logged, verifications;
beforeEach(async () => {
  Date.now = () => createdAt + 1000;
  directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-invites-')); store = createRoomStore('', directory);
  id = crypto.randomUUID(); host = issueHostAccess(); sent = []; logged = []; verifications = []; store.reserveInvites = createMemoryInviteCounter();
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
const dependencies = overrides => ({ allowedOrigins: new Set([base]), baseURL: base, accounts: true, getUser: async () => user, getSecret: async () => secret, sendVerification: async (headers, email, callback) => { verifications.push([email, callback]); }, store, env, createTransport: stub(), ...overrides });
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
  expect(email.subject).not.toMatch(/[\r\n\u202e]/); expect(email.subject).toStartWith('Ada Bcc: victim@example. com invited you');
  const long = renderInviteEmail({ kind: 'invite', senderName: 'n'.repeat(500), boardTitle: '🌿'.repeat(500), url: base, expiresAt: createdAt });
  expect([...long.subject].length).toBeLessThan(190); expect(long.subject.isWellFormed()).toBe(true);
});
test('addresses are strictly validated and de-duplicated', () => {
  for (const good of ['a@example.com', "o'neil+tag@mail.example.co.uk", 'x@xn--bcher-kva.example']) expect(isEmailAddress(good)).toBe(true);
  for (const bad of ['', 'a', 'a@b', 'a@@b.com', '.a@b.com', 'a..b@c.com', 'a@-b.com', 'a@b.com\r\nBcc: c@d.com', 'a@b.com\n', 'A <a@b.com>', '"a b"@c.com', 'a@b.com,c@d.com', 'a%b.com@relay.com', 'a(x)@b.com', 'é@b.com', `${'a'.repeat(65)}@b.com`, `a@${'b.'.repeat(130)}com`, 7, null, { address: 'a@b.com' }]) expect(isEmailAddress(bad)).toBe(false);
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
test('an unverified account can preview without its address, but never reaches the mail server', async () => {
  for (const emailVerified of [false, undefined, 'true']) {
    user.emailVerified = emailVerified; let transports = 0;
    expect(await post({}, { createTransport: () => { transports++; } })).toMatchObject({ status: 403, code: 'UNVERIFIED' }); expect(transports).toBe(0);
    const preview = await post({ action: 'preview' }); expect(preview.status).toBe(200); expect(preview.html).toContain('Ada Lovelace'); expect(preview.html).not.toContain('ada@example.com');
  }
  user.emailVerified = true; expect((await post({})).status).toBe(200); expect(sent).toHaveLength(1);
});
test('verification emails go only to the signed-in account, are limited, and need email to be set up', async () => {
  user.emailVerified = false; const verify = overrides => post({ action: 'verify', email: 'victim@example.com' }, overrides);
  expect((await verify({ env: {} })).code).toBe('EMAIL_UNAVAILABLE'); expect((await verify({ getUser: async () => null })).status).toBe(401); expect(verifications).toEqual([]);
  for (let n = 0; n < 3; n++) expect(await verify()).toMatchObject({ status: 200, verified: false });
  expect(verifications).toEqual(Array(3).fill(['ada@example.com', `/r/${shortRoomCode(id)}`]));
  user = { ...user, id: 'second', email: 'ada+two@example.com' }; expect((await verify()).status).toBe(429); expect(verifications).toHaveLength(3);
  user = { ...user, id: 'third', email: 'new@example.com' }; expect((await verify({ sendVerification: async () => { throw new Error('smtp-secret'); } }))).toMatchObject({ status: 503, code: 'UNAVAILABLE' });
  user.emailVerified = true; expect(await verify()).toMatchObject({ status: 200, verified: true }); expect(verifications).toHaveLength(3);
  const email = renderVerificationEmail({ name: '<b>Ada</b> evil.com', url: `${base}/api/auth/verify-email?token=a&callbackURL=%2F` });
  expect(email.html).toContain('&lt;b&gt;Ada&lt;/b&gt; evil. com'); expect(email.html).toContain('token=a&amp;callbackURL'); expect(email.html).not.toContain('<b>'); expect(email.text).toContain('one hour. Open it in the browser where you’re signed in'); expect(email.html).toContain('didn’t ask for it, ignore');
});
test('links are refused in notes and disarmed in names and titles', async () => {
  for (const note of ['see https://evil.example', 'HTTP://x', 'www.evil.com', 'go to evil.com now', 'evil。com', 'evil\u200b.com', 'ev\u00adil.co\u2060m', 'mailto:a@b', 'a@evil.com', 'http://1.2.3.4', '1.2.3.4/x', 'пример.рф', 'xn--e1afmkfd.xn--p1ai']) {
    expect(containsLink(note)).toBe(true); expect(await post({ note })).toMatchObject({ status: 400, code: 'NOTE' });
  }
  for (const note of ['', 'See you at 3.30 p.m. Bring v2.5, e.g. the plan... Thanks. Ada', 'Agenda: maps, notes']) expect(containsLink(note)).toBe(false);
  expect(sent).toEqual([]);
  for (const text of ['https://evil.com/a', 'hhttps://ttps://evil.com', 'www.evil.com', '1.2.3.4', 'a。com']) expect(containsLink(neutralizeLinks(text))).toBe(false);
  user.name = 'Bank https://evil.com'; const other = crypto.randomUUID();
  await store.create(other, 'Pay at www.evil.com · shared', '', { title: '', elements: [], markdownNotes: '' }, null, createdAt, host.hash);
  await post({ roomId: other }); expect(sent[0].subject).toBe('Bank evil. com invited you to “Pay at www. evil. com”');
  for (const text of [sent[0].text, sent[0].html, JSON.stringify(sent[0].replyTo)]) expect(text).not.toContain('evil.com');
});
test('a stranger is refused before the body is read, and an oversized upload is stopped early', async () => {
  const upload = (overrides, headers = {}) => {
    let pulled = 0, cancelled = false;
    const body = new ReadableStream({ pull(controller) { pulled++; if (pulled > 1000) controller.close(); else controller.enqueue(new Uint8Array(8192)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const request = new Request(`${base}/api/rooms/invite`, { method: 'POST', headers: { Origin: base, ...headers }, body, duplex: 'half' });
    return handleInvite(request, dependencies(overrides)).then(response => ({ status: response.status, pulled, cancelled, used: request.bodyUsed }));
  };
  expect(await upload({ getUser: async () => null })).toEqual({ status: 401, pulled: 0, cancelled: false, used: false });
  expect(await upload({}, { Origin: 'https://evil.example' })).toMatchObject({ status: 403, pulled: 0, used: false });
  expect(await upload()).toMatchObject({ status: 413, pulled: 3, cancelled: true });
  expect(await upload({}, { 'Content-Length': '10' })).toMatchObject({ status: 413, pulled: 3, cancelled: true });
  expect(await upload({}, { 'Content-Length': '999999' })).toMatchObject({ status: 413, pulled: 0 });
});
test('one address can receive only a few invitations a day from everyone together', async () => {
  const seen = [], count = createMemoryInviteCounter(); store.reserveInvites = windows => { seen.push(windows); return count(windows); };
  for (let n = 0; n < 3; n++) expect((await post({ recipients: ['victim@gmail.com'] })).status).toBe(200);
  user = { ...user, id: 'second-sender' };
  for (let n = 0; n < 2; n++) expect((await post({ recipients: ['Vic.tim+tag@googlemail.com'] })).status).toBe(200);
  const refused = await post({ recipients: ['fresh@example.com', 'victim@gmail.com'] });
  expect(refused).toMatchObject({ status: 429, code: 'LIMIT' }); expect(refused.error).not.toMatch(/victim|person|recipient|address|\d/i); expect(refused.results).toBeUndefined(); expect(sent).toHaveLength(5);
  expect((await post({ recipients: ['fresh@example.com'] })).status).toBe(200);
  expect(JSON.stringify([seen, logged])).not.toMatch(/victim|vic\.tim|fresh|@/i);
  expect(recipientKey('a@example.com', secret)).not.toBe(recipientKey('a@example.com', 'another-secret')); expect(() => recipientKey('a@example.com', '')).toThrow();
  expect((await post({ recipients: ['a@example.com'] }, { getSecret: async () => '' })).status).toBe(503);
});
test('aliases of one inbox get one email and count once', async () => {
  const aliases = Array.from({ length: 8 }, (_, n) => `victim+${n}@example.com`), result = await post({ recipients: [...aliases, 'other@example.com'] });
  expect(result).toMatchObject({ status: 200, combined: 7, results: [{ email: 'victim+0@example.com', status: 'sent' }, { email: 'other@example.com', status: 'sent' }] }); expect(sent).toHaveLength(2);
  for (let n = 0; n < 4; n++) expect((await post({ recipients: aliases })).status).toBe(200);
  expect((await post({ recipients: aliases })).status).toBe(429); expect(sent).toHaveLength(6);
});
test('a fresh memory count refuses more than the limit and keeps nothing', async () => {
  const reserve = createMemoryInviteCounter(), windows = amount => inviteWindows({ userId: 'u', roomId: 'r', recipients: Array(amount).fill('inbox') });
  expect((await reserve(windows(6))).key).toBe('recipient-day:inbox'); expect(await reserve(windows(5))).toBeNull(); expect((await reserve(windows(1))).key).toBe('recipient-day:inbox');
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
  const result = await post({ recipients: ['ok@example.com', 'typo@example.com', 'big@example.com', 'later@example.com'] }, { createTransport: stub(message => {
    if (message.to.address === 'typo@example.com') throw fault('EENVELOPE', { command: 'RCPT TO', responseCode: 550 });
    if (message.to.address === 'big@example.com') throw fault('EMESSAGE');
    if (message.to.address === 'later@example.com') throw fault('EENVELOPE', { command: 'RCPT TO', responseCode: 451 });
  }) });
  expect(result.results.map(item => item.status)).toEqual(['sent', 'rejected', 'failed', 'failed']);
  expect(JSON.stringify([result, logged])).not.toMatch(/smtp-secret|535/); expect(logged.join()).not.toContain('@'); expect(logged).toHaveLength(3);
});
test('a connection dropped after the message was handed over is never resent', async () => {
  let messages = 0;
  const server = net.createServer(socket => { let data = false; socket.on('error', () => {}); socket.write('220 stub\r\n'); socket.on('data', chunk => {
    const text = chunk.toString(); if (data) { if (text.endsWith('\r\n.\r\n')) { messages++; socket.destroy(); } return; }
    if (/^DATA/i.test(text)) { data = true; socket.write('354 go\r\n'); } else socket.write('250 ok\r\n');
  }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const settings = smtpSettings({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.address().port), SMTP_FROM: 'desk@example.com' });
    expect(await deliverMail({ transport: createMailTransport(settings), from: settings.from, email: { subject: 's', html: 'h', text: 't' }, recipients: ['a@example.com'] })).toEqual([{ email: 'a@example.com', status: 'unconfirmed' }]);
    await new Promise(resolve => setTimeout(resolve, 400)); expect(messages).toBe(1);
  } finally { server.close(); }
});
test('a broken mail server stops the batch early and a slow one cannot outlive the request', async () => {
  const people = Array.from({ length: 10 }, (_, n) => `p${n}@example.com`), email = { subject: 's', html: 'h', text: 't' };
  const run = async (error, extra) => { let attempts = 0, closed = 0; const results = await deliverMail({ from: 'desk@example.com', email, recipients: people, transport: { sendMail: async () => { attempts++; return error ? Promise.reject(error) : new Promise(() => {}); }, close: () => closed++ }, ...extra }); expect(closed).toBe(1); return { attempts, statuses: [...new Set(results.map(item => item.status))] }; };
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
  let batch = 0; const fresh = () => { batch++; return Array.from({ length: 10 }, (_, n) => `p${batch}-${n}@example.com`); };
  expect((await post({ recipients: fresh() })).status).toBe(200); expect((await post({ recipients: fresh() })).status).toBe(200);
  const refused = await post({}); expect(refused).toMatchObject({ status: 429, code: 'LIMIT' }); expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0); expect(sent).toHaveLength(20);
  for (let n = 0; n < 3; n++) { user = { ...user, id: `other-${n}` }; expect((await post({ recipients: fresh() })).status).toBe(200); }
  user = { ...user, id: 'last' }; expect((await post({})).status).toBe(429); expect(sent).toHaveLength(50);
  Date.now = () => createdAt + 24 * 60 * 60 * 1000; expect((await post({})).status).toBe(200);
});
test('the site-wide limit holds across new accounts and new rooms', async () => {
  const reserve = createMemoryInviteCounter(), site = INVITE_LIMITS.find(item => item.scope === 'site').limit;
  let accepted = 0, refused;
  while (!(refused = await reserve(inviteWindows({ userId: `u${accepted}`, roomId: `r${accepted}`, recipients: Array.from({ length: 10 }, (_, n) => `h${accepted}-${n}`) })))) accepted += 10;
  expect([accepted, refused.key]).toEqual([site, 'site-day:all']);
});
test('PostgreSQL reserves every window in one transaction and rolls back a refusal', async () => {
  const Original = pg.Pool, log = []; let refuseAt = Infinity, released = 0;
  const run = async (sql, values) => { log.push({ sql, values }); return { rows: [], rowCount: sql.startsWith('INSERT') && log.filter(item => item.sql.startsWith('INSERT')).length >= refuseAt ? 0 : 1 }; };
  pg.Pool = class { query = run; async connect() { return { query: run, release: () => released++ }; } async end() {} };
  const database = createRoomStore('postgres://test:test@localhost/test');
  try {
    await database.ready(); expect(log[0].sql).toContain('CREATE TABLE IF NOT EXISTS knotleaf_invite_counts'); log.length = 0;
    const windows = inviteWindows({ userId: 'u', roomId: id, recipients: ['h2', 'h1', 'h2'] });
    expect(windows.map(item => [item.key.split(':')[0], item.amount])).toEqual([['user-hour', 3], ['user-day', 3], ['room-day', 3], ['recipient-day', 1], ['recipient-day', 2], ['site-day', 3]]);
    expect(await database.reserveInvites(windows)).toBeNull();
    expect(log.map(item => item.sql.split(' ')[0])).toEqual(['BEGIN', ...Array(6).fill('INSERT'), 'DELETE', 'COMMIT']);
    expect(log[1].sql).toMatch(/WHERE \$3::integer <= \$4::integer\s+ON CONFLICT/); expect(log[1].values).toEqual([windows[0].key, new Date(windows[0].start), 3, 20]); expect(JSON.stringify(log)).not.toContain('@');
    log.length = 0; refuseAt = 3; expect(await database.reserveInvites(windows)).toBe(windows[2]); expect(log.at(-1).sql).toBe('ROLLBACK'); expect(released).toBe(2);
  } finally { await database.close(); pg.Pool = Original; }
});
test('status reveals only whether email can be used, and proxy-only sites have no host store', async () => {
  const status = async overrides => (await inviteStatus(new Request(`${base}/api/rooms/invite`), dependencies(overrides))).json();
  expect(await status()).toEqual({ configured: true, accounts: true, supported: true, signedIn: true, verified: true });
  expect(await status({ env: {}, store: null, getUser: async () => { throw new Error('down'); } })).toEqual({ configured: false, accounts: true, supported: false, signedIn: false, verified: false });
  user.emailVerified = false; expect(await status()).toMatchObject({ signedIn: true, verified: false });
  shareRoomStore(undefined); expect(hostRoomStore({})).toBeNull();
  shareRoomStore(store); expect(hostRoomStore({})).toBe(store); shareRoomStore(undefined);
});
