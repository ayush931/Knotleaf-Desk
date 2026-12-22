// The one place the room lifetime is defined. SQL, timers, emails and on-screen text derive from it.
export const ROOM_LIFETIME_DAYS = 365;
export const ROOM_LIFETIME_HOURS = ROOM_LIFETIME_DAYS * 24;
export const ROOM_LIFETIME_MS = ROOM_LIFETIME_HOURS * 60 * 60 * 1000;
export const ROOM_LIFETIME_TEXT = `${ROOM_LIFETIME_DAYS} days`;
/** Hours, not days: PostgreSQL day intervals follow daylight saving and would drift from ROOM_LIFETIME_MS. */
export const ROOM_LIFETIME_SQL = `interval '${ROOM_LIFETIME_HOURS} hours'`;
export function roomExpiresAt(createdAt) {
  const created = typeof createdAt === 'number' ? createdAt : Date.parse(createdAt);
  return Number.isFinite(created) ? created + ROOM_LIFETIME_MS : 0;
}
/** UTC everywhere, so the email and the app name the same day for people in different time zones. */
export function formatRoomExpiry(expiresAt) {
  const date = new Date(expiresAt), part = options => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(date);
  return `${part({ day: 'numeric', month: 'long', year: 'numeric' })} at ${part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} UTC`;
}
/** The promise shown wherever a link is created, displayed or emailed. Without a date it states the general rule.
 * @param {string | number | Date} [expiresAt] @param {string} [unopened] */
export function roomLinkLifetime(expiresAt, unopened = 'even if nobody opens it') {
  return expiresAt === undefined
    ? `Invite links stay active for ${ROOM_LIFETIME_TEXT} after the room is created, even if nobody opens them.`
    : `This link stays active until ${formatRoomExpiry(expiresAt)}, ${ROOM_LIFETIME_TEXT} after it was created, ${unopened}.`;
}
