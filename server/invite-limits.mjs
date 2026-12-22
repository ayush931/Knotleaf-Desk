const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
/** Counted per recipient. The site-wide cap holds even if someone creates many accounts and rooms. */
export const INVITE_LIMITS = [
  { scope: 'user', name: 'user-hour', window: HOUR, limit: 20 },
  { scope: 'user', name: 'user-day', window: DAY, limit: 50 },
  { scope: 'room', name: 'room-day', window: DAY, limit: 50 },
  { scope: 'site', name: 'site-day', window: DAY, limit: 200 },
];
export function inviteWindows({ userId, roomId, now = Date.now() }) {
  const ids = { user: userId, room: roomId, site: 'all' };
  return INVITE_LIMITS.map(({ scope, name, window, limit }) => {
    const start = Math.floor(now / window) * window;
    return { scope, key: `${name}:${ids[scope]}`, start, end: start + window, limit };
  });
}
/** For installations without PostgreSQL. Resolves to the window that refused, or null once reserved. */
export function createMemoryInviteCounter() {
  const counts = new Map();
  return async (windows, amount) => {
    for (const [key, entry] of counts) if (entry.end <= windows[0].start) counts.delete(key);
    const current = window => { const entry = counts.get(window.key); return entry?.end === window.end ? entry.sent : 0; };
    const refused = windows.find(window => current(window) + amount > window.limit);
    if (refused) return refused;
    for (const window of windows) counts.set(window.key, { end: window.end, sent: current(window) + amount });
    return null;
  };
}
