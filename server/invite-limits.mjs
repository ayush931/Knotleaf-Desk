import { createHmac } from 'node:crypto';
const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
/** Counted per recipient. The site-wide caps hold even if someone creates many accounts and rooms. */
export const INVITE_LIMITS = [
  { scope: 'user', name: 'user-hour', window: HOUR, limit: 20 },
  { scope: 'user', name: 'user-day', window: DAY, limit: 50 },
  { scope: 'room', name: 'room-day', window: DAY, limit: 50 },
  { scope: 'recipient', name: 'recipient-day', window: DAY, limit: 5 },
  { scope: 'site', name: 'site-day', window: DAY, limit: 200 },
];
/** Verification emails have their own caps, so neither kind can use up the other's. */
export const VERIFICATION_LIMITS = [
  { scope: 'recipient', name: 'verify-hour', window: HOUR, limit: 3 },
  { scope: 'recipient', name: 'verify-day', window: DAY, limit: 5 },
  { scope: 'site', name: 'verify-site-day', window: DAY, limit: 100 },
];
/** A keyed hash, so stored counts cannot be turned back into addresses. Tags and Gmail dots reach the same inbox. */
export function recipientKey(address, secret) {
  if (!secret) throw new Error('Recipient limits need the account secret');
  let [name, domain] = address.toLowerCase().split('@');
  name = name.replace(/\+.*$/, '') || name;
  if (['gmail.com', 'googlemail.com'].includes(domain)) { name = name.replaceAll('.', ''); domain = 'gmail.com'; }
  return createHmac('sha256', secret).update(`invite-recipient:${name}@${domain}`).digest('base64url');
}
/** Lists every count to reserve, always in the same order so concurrent transactions cannot deadlock. */
function windows(limits, { now, amount, ids, recipients }) {
  const people = new Map();
  for (const key of [...recipients].sort()) people.set(key, (people.get(key) || 0) + 1);
  return limits.flatMap(({ scope, name, window, limit }) => {
    const start = Math.floor(now / window) * window, entry = (id, count) => ({ key: `${name}:${id}`, start, end: start + window, limit, amount: count });
    return scope === 'recipient' ? [...people].map(([key, count]) => entry(key, count)) : [entry(ids[scope], amount)];
  });
}
export const inviteWindows = ({ userId, roomId, recipients, now = Date.now() }) =>
  windows(INVITE_LIMITS, { now, amount: recipients.length, recipients, ids: { user: userId, room: roomId, site: 'all' } });
export const verificationWindows = ({ recipient, now = Date.now() }) =>
  windows(VERIFICATION_LIMITS, { now, amount: 1, recipients: [recipient], ids: { site: 'all' } });
/** For installations without PostgreSQL. Resolves to the window that refused, or null once all are reserved. */
export function createMemoryInviteCounter() {
  const counts = new Map();
  return async requested => {
    const now = Math.max(...requested.map(window => window.start));
    for (const [key, entry] of counts) if (entry.end <= now) counts.delete(key);
    const current = window => { const entry = counts.get(window.key); return entry?.end === window.end ? entry.sent : 0; };
    const refused = requested.find(window => current(window) + window.amount > window.limit);
    if (refused) return refused;
    for (const window of requested) counts.set(window.key, { end: window.end, sent: current(window) + window.amount });
    return null;
  };
}
