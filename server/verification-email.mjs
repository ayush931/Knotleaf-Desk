import { isEmailAddress } from '../lib/emailRules.mjs';
import { button, emailDocument, emailLine, escapeHtml, fallbackLink, paragraph, small } from './email-layout.mjs';
import { createMailTransport, deliverMail } from './mailer.mjs';
import { smtpSettings } from './smtp.mjs';

export function renderVerificationEmail({ name, url }) {
  const who = emailLine(name, 60), subject = 'Confirm your email address for Knotleaf Desk', heading = 'Confirm your email address';
  const opening = `${who ? `Hello ${who}. ` : ''}Confirm this address to send room invitations from Knotleaf Desk.`;
  const lifetime = 'This link works for one hour. Open it in the browser where you’re signed in to Knotleaf Desk.';
  const reason = 'You received this email because someone used your address for a Knotleaf Desk account. If you didn’t ask for it, ignore this email.';
  return {
    subject,
    text: [heading, '', opening, '', 'Confirm email address:', url, '', lifetime, '', '--', reason].join('\n'),
    html: emailDocument({ subject, heading, reason, preheader: lifetime, content: [paragraph(escapeHtml(opening)), button('Confirm email address', url), fallbackLink(url), small(lifetime)] }),
  };
}
/** Better Auth builds the link from the configured origin. Throws without details unless the mail server accepted it. */
export async function sendVerificationEmail({ user, url }, env = process.env) {
  const settings = smtpSettings(env);
  if (!settings || !isEmailAddress(user.email)) throw new Error('Verification email unavailable');
  const [result] = await deliverMail({
    transport: createMailTransport(settings), from: settings.from, recipients: [user.email], email: renderVerificationEmail({ name: user.name, url }),
    onError: error => console.error('Verification email failed', { code: error?.code, responseCode: error?.responseCode }),
  });
  if (result.status !== 'sent') throw new Error('Verification email was not accepted');
}
