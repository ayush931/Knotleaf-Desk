import { neutralizeLinks, removeHidden } from '../lib/emailRules.mjs';
import { workspacePalette } from '../lib/workspaceThemes.ts';

const color = workspacePalette('board', 'light');
const sans = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
/** One safe line for a name or title: no line breaks, hidden characters or text a mail app would turn into a link. */
export function emailLine(value, limit) {
  const text = neutralizeLinks(removeHidden(String(value ?? '').slice(0, 1000).replace(/[\p{Cc}\u2028\u2029]+/gu, ' '))).replace(/\s+/g, ' ').trim();
  const characters = [...text];
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('').trimEnd()}…` : text;
}

// Content passed to these helpers is HTML unless noted; escape user values first.
export const paragraph = (content, style = '') => `<p style="margin:0 0 16px;font-family:${sans};font-size:16px;line-height:24px;color:${color.ink};word-break:break-word;${style}">${content}</p>`;
export const small = (content, style = '') => paragraph(content, `font-size:14px;line-height:21px;color:${color.muted};${style}`);
/** Takes plain text. */
export const panel = (label, text) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;"><tr><td bgcolor="${color.background}" style="padding:16px;background-color:${color.background};border-radius:8px;font-family:${sans};font-size:16px;line-height:24px;color:${color.ink};word-break:break-word;"><span style="font-size:14px;line-height:21px;color:${color.muted};">${escapeHtml(label)}</span><br>${escapeHtml(text).replace(/\n/g, '<br>')}</td></tr></table>`;
/** Takes plain text and a URL. The thick border keeps the whole button clickable in Outlook. */
export const button = (label, url) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr><td bgcolor="${color.accent}" style="background-color:${color.accent};border-radius:8px;"><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${color.accent};border:solid ${color.accent};border-width:12px 24px;border-radius:8px;font-family:${sans};font-size:16px;line-height:24px;font-weight:600;color:${color.accentInk};text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;
export const fallbackLink = url => small(`If the button doesn’t work, copy this link into your browser:<br><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="color:${color.accent};text-decoration:underline;word-break:break-all;">${escapeHtml(url)}</a>`);

/** The shared page around every email. `content` is HTML; the other values are plain text. */
export const emailDocument = ({ subject, preheader, heading, content, reason }) => `<!DOCTYPE html>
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
${content.filter(Boolean).join('\n')}
</td></tr>
<tr><td style="padding:16px 4px 0;">${small(escapeHtml(reason), 'margin:0;font-size:13px;line-height:20px;')}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
