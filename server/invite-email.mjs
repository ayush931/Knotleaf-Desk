import { workspacePalette } from '../lib/workspaceThemes.ts';
import { formatRoomExpiry, roomLinkLifetime } from '../lib/roomExpiry.mjs';

const color = workspacePalette('board', 'light');
const sans = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
/** One safe line: no line breaks, control characters or text-direction overrides. */
export function inviteLine(value, limit) {
  const text = String(value ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  const characters = [...text];
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('').trimEnd()}…` : text;
}

/**
 * Builds an invitation or reminder. It has no side effects, so the preview is exactly what is sent.
 * @param {{ kind: 'invite' | 'reminder', senderName: string, senderEmail?: string, boardTitle: string, note?: string, url: string, expiresAt: string | number | Date }} input
 * @returns {{ subject: string, html: string, text: string }}
 */
export function renderInviteEmail({ kind, senderName, senderEmail, boardTitle, note, url, expiresAt }) {
  const sender = inviteLine(senderName, 60) || 'A Knotleaf Desk user';
  const title = inviteLine(boardTitle, 100) || 'Untitled board';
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

  const paragraph = (content, style = '') => `<p style="margin:0 0 16px;font-family:${sans};font-size:16px;line-height:24px;color:${color.ink};${style}">${content}</p>`;
  const small = (content, style = '') => paragraph(content, `font-size:14px;line-height:21px;color:${color.muted};${style}`);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${escapeHtml(subject)}</title>
</head>
<body bgcolor="${color.background}" style="margin:0;padding:0;background-color:${color.background};color:${color.ink};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:${color.background};">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${color.background}" style="background-color:${color.background};">
<tr><td align="center" style="padding:32px 12px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr><td style="padding:0 4px 16px;font-family:${sans};font-size:16px;line-height:24px;font-weight:600;color:${color.ink};">Knotleaf Desk</td></tr>
<tr><td bgcolor="${color.panel}" style="padding:32px 24px 16px;background-color:${color.panel};border:1px solid ${color.border};border-radius:12px;">
<h1 style="margin:0 0 16px;font-family:${sans};font-size:24px;line-height:32px;font-weight:600;color:${color.ink};">${escapeHtml(heading)}</h1>
${paragraph(`${escapeHtml(opening[0])}<strong style="font-weight:600;">“${escapeHtml(title)}”</strong>${escapeHtml(opening[1])}`, 'word-break:break-word;')}
${note ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;"><tr><td bgcolor="${color.background}" style="padding:16px;background-color:${color.background};border-radius:8px;font-family:${sans};font-size:16px;line-height:24px;color:${color.ink};word-break:break-word;"><span style="font-size:14px;line-height:21px;color:${color.muted};">Note from ${escapeHtml(sender)}</span><br>${escapeHtml(note).replace(/\n/g, '<br>')}</td></tr></table>` : ''}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr><td bgcolor="${color.accent}" style="background-color:${color.accent};border-radius:8px;"><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${color.accent};border:solid ${color.accent};border-width:12px 24px;border-radius:8px;font-family:${sans};font-size:16px;line-height:24px;font-weight:600;color:${color.accentInk};text-decoration:none;">Open the board</a></td></tr></table>
${small(`If the button doesn’t work, copy this link into your browser:<br><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="color:${color.accent};text-decoration:underline;word-break:break-all;">${escapeHtml(url)}</a>`)}
${small(escapeHtml(lifetime))}
${small(escapeHtml(access))}
</td></tr>
<tr><td style="padding:16px 4px 0;">${small(escapeHtml(reason), 'margin:0;font-size:13px;line-height:20px;word-break:break-word;')}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
  return { subject, html, text };
}
