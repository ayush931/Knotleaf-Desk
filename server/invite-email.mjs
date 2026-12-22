import { button, emailDocument, emailLine, escapeHtml, fallbackLink, paragraph, panel, small } from './email-layout.mjs';
import { formatRoomExpiry, roomLinkLifetime } from '../lib/roomExpiry.mjs';

/**
 * Builds an invitation or reminder. It has no side effects, so the preview is exactly what is sent.
 * @param {{ kind: 'invite' | 'reminder', senderName: string, senderEmail?: string, boardTitle: string, note?: string, url: string, expiresAt: string | number | Date }} input
 * @returns {{ subject: string, html: string, text: string }}
 */
export function renderInviteEmail({ kind, senderName, senderEmail, boardTitle, note, url, expiresAt }) {
  const sender = emailLine(senderName, 60) || 'A Knotleaf Desk user';
  const title = emailLine(boardTitle, 100) || 'Untitled board';
  const from = senderEmail ? `${sender} (${senderEmail})` : sender;
  const reminder = kind === 'reminder';
  const subject = reminder ? `Reminder: ${sender} invited you to “${title}”` : `${sender} invited you to “${title}”`;
  const heading = reminder ? 'Your invitation is still open' : 'You’re invited to a shared board';
  const opening = reminder
    ? [`${from} sent this reminder about the board `, '. You can still join whenever you’re ready.']
    : [`${from} invited you to work together on the board `, '. You can draw and write notes there at the same time as everyone else.'];
  const lifetime = roomLinkLifetime(expiresAt, 'even if you haven’t opened it yet');
  const access = 'Anyone with this link can join and edit the board, so forward it only to people you trust. You don’t need an account.';
  const reason = `You received this email because ${sender} entered your address in Knotleaf Desk. If you weren’t expecting it, you can ignore it.`;
  const preheader = `Open the board any time until ${formatRoomExpiry(expiresAt)}.`;
  const text = [
    heading, '', `${opening[0]}“${title}”${opening[1]}`,
    ...(note ? ['', `Note from ${sender}:`, note] : []),
    '', 'Open the board:', url, '', lifetime, '', access, '', '--', reason,
  ].join('\n');

  const html = emailDocument({ subject, preheader, heading, reason, content: [
    paragraph(`${escapeHtml(opening[0])}<strong style="font-weight:600;">“${escapeHtml(title)}”</strong>${escapeHtml(opening[1])}`),
    note ? panel(`Note from ${sender}`, note) : '',
    button('Open the board', url), fallbackLink(url), small(escapeHtml(lifetime)), small(escapeHtml(access)),
  ] });
  return { subject, html, text };
}
