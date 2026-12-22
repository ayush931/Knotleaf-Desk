import { test, expect, beforeAll, beforeEach, afterEach, afterAll, mock } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';
import { saveRoomHostAccess } from '../lib/roomAccess.ts';

let session = null;
mock.module('../lib/authClient.ts', () => ({ authClient: { useSession: () => ({ data: session, isPending: false, error: null, refetch() {} }), signIn: {}, signUp: {} } }));
const { CollaborationPanel } = await import('../components/CollaborationPanel.tsx');
const token = 'b'.repeat(64), expiresAt = Date.UTC(2027, 11, 22, 14, 5);
let browser, root, createRoot, originalFetch, id, status, calls, respond;
const previous = new Map();
beforeAll(async () => {
  browser = new Window({ url: 'https://desk.example/' });
  for (const [key, value] of Object.entries({ window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage, HTMLElement: browser.HTMLElement, Node: browser.Node, Event: browser.Event, KeyboardEvent: browser.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import('react-dom/client')); originalFetch = globalThis.fetch;
});
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
  id = crypto.randomUUID(); session = null; calls = []; status = { configured: true, accounts: true, supported: true, signedIn: true, verified: true };
  respond = async () => Response.json({ results: [] });
  globalThis.fetch = async (url, options = {}) => {
    if (options.method !== 'POST') return String(url) === '/api/rooms/invite' ? (status ? Response.json(status) : new Response(null, { status: 503 })) : Response.json({ enabled: true, google: false });
    calls.push({ url, body: JSON.parse(options.body) }); return respond(options);
  };
});
afterEach(async () => { await act(async () => root.unmount()); await browser.happyDOM.abort(); });
afterAll(() => { globalThis.fetch = originalFetch; browser.close(); for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; });

const element = props => React.createElement(CollaborationPanel, { roomId: id, expiresAt, status: 'connected', people: [], onCreate: async () => {}, onJoin() {}, onName() {}, onLeave() {}, ...props });
async function open({ host = true, ...props } = {}) {
  if (host) saveRoomHostAccess(id, token, new Date(Date.now() + 1e9).toISOString());
  await act(async () => root.render(element(props)));
  await act(async () => document.querySelector('[aria-label="Open collaboration"]').click()); await act(async () => {});
}
const dialog = () => document.querySelector('dialog'), button = text => [...document.querySelectorAll('button')].find(el => el.textContent === text);
const addresses = () => document.querySelector('textarea[inputmode="email"]'), form = () => addresses()?.closest('form');
async function type(input, value) { Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value').set.call(input, value); await act(async () => input.dispatchEvent(new browser.Event('input', { bubbles: true }))); }
const submit = () => act(async () => { form().dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true })); });

test('the link lifetime and exact date are stated before and after a room exists', async () => {
  await open(); expect(dialog().textContent).toContain('This link stays active until 22 December 2027 at 14:05 UTC, 365 days after it was created, even if nobody opens it.');
  await act(async () => root.render(element({ roomId: undefined, expiresAt: undefined })));
  expect(dialog().textContent).toContain('Invite links stay active for 365 days after the room is created'); expect(form()).toBeUndefined();
});
test('people who cannot send are told why and keep the copyable link', async () => {
  for (const [change, text] of [[{ configured: false }, 'Email is not set up on this site'], [{ supported: false }, 'can’t confirm who hosts a room'], [{ accounts: false }, 'accounts are not set up'], [{ signedIn: false }, 'Sign in to email this link']]) {
    status = { configured: true, accounts: true, supported: true, signedIn: true, verified: true, ...change }; await open();
    expect(dialog().textContent).toContain(text); expect(form()).toBeUndefined(); expect(document.querySelector('[aria-label="Room invite link"]').value).toContain('/r/');
    if (change.signedIn === false) expect(dialog().querySelector('[aria-label="Sign in"]')).not.toBeNull();
    await act(async () => root.unmount()); root = (await import('react-dom/client')).createRoot(document.getElementById('root'));
  }
});
test('a guest sees who can send, and a failed check can be retried', async () => {
  await open({ host: false }); expect(dialog().textContent).toContain('Only the person who created this room can email invitations');
  await act(async () => root.unmount()); root = createRoot(document.getElementById('root')); id = crypto.randomUUID();
  status = null; await open(); expect(dialog().textContent).toContain('Could not check email settings');
  status = { configured: true, accounts: true, supported: true, signedIn: true, verified: true }; await act(async () => button('Try again').click()); await act(async () => {}); expect(form()).toBeTruthy();
});
test('addresses are checked before sending, with the field focused and described', async () => {
  await open();
  for (const [value, message] of [['', 'Enter at least one email address'], ['good@example.com, nope', 'Check this address: nope'], [Array.from({ length: 11 }, (_, n) => `p${n}@example.com`).join(' '), 'You entered 11']]) {
    await type(addresses(), value); await submit();
    expect(calls).toEqual([]); expect(document.activeElement).toBe(addresses()); expect(addresses().getAttribute('aria-invalid')).toBe('true');
    const described = addresses().getAttribute('aria-describedby').split(' ').map(key => document.getElementById(key).textContent).join(' '); expect(described).toContain(message);
  }
});
test('sending is single-flight, reports each person and keeps only addresses worth retrying', async () => {
  let finish; respond = () => new Promise(resolve => { finish = resolve; });
  await open(); await type(addresses(), 'a@example.com, typo@example.com b@example.com'); await submit(); await submit();
  expect(calls).toHaveLength(1); expect(button('Sending…').disabled).toBe(true);
  expect(calls[0]).toEqual({ url: '/api/rooms/invite', body: { action: 'send', kind: 'invite', roomId: id, hostToken: token, note: '', recipients: ['a@example.com', 'typo@example.com', 'b@example.com'] } });
  await act(async () => finish(Response.json({ results: [{ email: 'a@example.com', status: 'sent' }, { email: 'typo@example.com', status: 'rejected' }, { email: 'b@example.com', status: 'unconfirmed' }] })));
  expect(form().textContent).toContain('Sent to 1 of 3 people.'); expect(form().textContent).toContain('typo@example.com: The mail server refused'); expect(form().textContent).toContain('b@example.com: Not confirmed');
  expect(addresses().value).toBe('typo@example.com');
  respond = async () => Response.json({ results: [{ email: 'c@example.com', status: 'sent' }] }); await type(addresses(), 'c@example.com'); await submit();
  expect(form().textContent).toContain('Sent to 1 person.'); expect(addresses().value).toBe('');
  await submit(); expect(form().textContent).toContain('Enter at least one'); expect(form().textContent).not.toContain('Sent to');
});
test('dismissing the nested sign-in dialog leaves the room panel open', async () => {
  status = { ...status, signedIn: false }; await open(); await act(async () => dialog().querySelector('[aria-label="Sign in"]').click());
  const nested = [...document.querySelectorAll('dialog')].at(-1); expect(nested).not.toBe(dialog());
  await act(async () => { nested.dispatchEvent(new browser.Event('cancel', { cancelable: true })); });
  expect(document.querySelectorAll('dialog')).toHaveLength(1); expect(dialog().open).toBe(true);
});
test('a reminder can be previewed in a script-free frame, and edits clear a stale preview', async () => {
  respond = async () => Response.json({ subject: 'Reminder: hello', html: '<p>Exact</p>' });
  await open(); await act(async () => document.querySelectorAll('input[type=radio]')[1].click());
  expect(button('Send reminder')).toBeTruthy(); await act(async () => button('Preview email').click());
  expect(calls[0].body).toMatchObject({ action: 'preview', kind: 'reminder' }); expect(calls[0].body.recipients).toBeUndefined();
  const frame = document.querySelector('iframe'); expect(frame.getAttribute('sandbox')).toBe(''); expect(frame.getAttribute('srcdoc')).toBe('<p>Exact</p>'); expect(frame.title).toBe('Preview of the reminder email'); expect(form().textContent).toContain('Subject: Reminder: hello');
  await type(document.querySelector('textarea[maxlength="500"]'), 'New note'); expect(document.querySelector('iframe')).toBeNull();
});
test('limits, lost connections and an ended session keep the typed addresses or explain what to do', async () => {
  await open(); await type(addresses(), 'a@example.com');
  respond = async () => Response.json({ code: 'LIMIT', error: 'You have reached the limit.' }, { status: 429 }); await submit(); expect(document.querySelector('form [role=alert]').textContent).toBe('You have reached the limit.'); expect(addresses().value).toBe('a@example.com');
  respond = async () => { throw new Error('offline'); }; await submit(); expect(document.querySelector('form [role=alert]').textContent).toContain('Could not confirm whether your emails were sent'); expect(addresses().value).toBe('a@example.com');
  await act(async () => button('Close collaboration')?.click()); respond = async () => Response.json({ code: 'SIGNED_OUT' }, { status: 401 }); await submit(); expect(dialog().textContent).toContain('Sign in to email this link');
});
test('an unverified host is told why and can request the verification email', async () => {
  status = { ...status, verified: false }; await open(); expect(form()).toBeUndefined(); expect(dialog().textContent).toContain('Confirm your account’s email address');
  respond = async () => Response.json({ error: 'Limit reached.' }, { status: 429 }); await act(async () => button('Send verification email').click()); expect(dialog().textContent).toContain('Limit reached.');
  respond = async () => Response.json({ verified: false }); await act(async () => button('Send verification email').click());
  expect(calls.at(-1).body).toEqual({ action: 'verify', roomId: id }); expect(dialog().textContent).toContain('Verification email sent');
  status = { ...status, verified: true }; await act(async () => button('Check again').click()); await act(async () => {}); expect(form()).toBeTruthy();
  respond = async () => Response.json({ code: 'UNVERIFIED' }, { status: 403 }); await type(addresses(), 'a@example.com'); await submit(); expect(button('Send verification email')).toBeTruthy();
});
test('the host is told when several addresses reached one inbox', async () => {
  await open(); respond = async () => Response.json({ results: [{ email: 'a@example.com', status: 'sent' }], combined: 1 });
  await type(addresses(), 'a@example.com, a+b@example.com'); await submit(); expect(dialog().textContent).toContain('Sent to 1 person.'); expect(dialog().textContent).toContain('go to the same inbox');
});
test('a link in the note is refused beside the note, before anything is sent', async () => {
  await open(); await type(addresses(), 'a@example.com'); const note = document.querySelector('textarea[maxlength="500"]'); await type(note, 'see evil.com'); await submit();
  expect(calls).toEqual([]); expect(document.activeElement).toBe(note); expect(note.getAttribute('aria-invalid')).toBe('true'); expect(document.querySelector('form [role=alert]').textContent).toContain('Remove links');
});
