import { createTransport } from 'nodemailer';
import { isInviteAddress } from '../lib/inviteRules.ts';

/** Returns null unless every setting needed to send is present, so the app can say email is not set up.
 * @param {Record<string, string | undefined>} [env] */
export function smtpSettings(env = process.env) {
  const host = env.SMTP_HOST?.trim(), user = env.SMTP_USER?.trim(), pass = env.SMTP_PASS;
  const sender = (env.SMTP_FROM?.trim() || user || '').match(/^(?:"?([^"<>]*?)"?\s*<([^<>\s]+)>|(\S+))$/);
  const address = sender?.[2] || sender?.[3], port = Number(env.SMTP_PORT?.trim() || 587);
  if (!host || !isInviteAddress(address) || !!user !== !!pass || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const local = ['localhost', '127.0.0.1', '::1'].includes(host), secure = port === 465;
  return {
    from: { name: sender?.[1]?.trim() || 'Knotleaf Desk', address },
    transport: {
      host, port, secure,
      requireTLS: !secure && !local,
      ...(user ? { auth: { user, pass } } : {}),
      pool: true, maxConnections: 3,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      disableFileAccess: true, disableUrlAccess: true,
    },
  };
}
export const createInviteTransport = settings => createTransport(settings.transport);

/** Whether an attempt reached the point where the server may already have accepted the message. */
function outcome(error) {
  if (error?.code === 'EENVELOPE' && error.command === 'RCPT TO') return { status: 'rejected' };
  if (['EMESSAGE', 'ESTREAM'].includes(error?.code)) return { status: 'failed' };
  const refused = ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error?.originalCode);
  const lost = error?.timeoutType === 'SOCKET_TIMEOUT' || (['ECONNECTION', 'ESOCKET'].includes(error?.code) && !refused);
  return { status: lost ? 'unconfirmed' : 'failed', stop: true };
}

/**
 * One message per person, so nobody sees another address. Stops early when the mail server itself is
 * the problem, and always finishes before the serverless time limit.
 * @param {{ transport: any, from: object, replyTo?: object, email: { subject: string, html: string, text: string }, recipients: string[], deadlineMs?: number, onError?: (error: any) => void }} options
 * @returns {Promise<{ email: string, status: import('../lib/inviteRules').InviteStatus }[]>}
 */
export async function deliverInvites({ transport, from, replyTo, email, recipients, deadlineMs = 45000, onError = () => {} }) {
  const results = recipients.map(address => ({ email: address, status: 'failed' }));
  let next = 0, stopped = false, timer;
  const work = async () => {
    while (!stopped && next < results.length) {
      const result = results[next++];
      result.status = 'unconfirmed';
      try {
        const info = await transport.sendMail({ from, ...(replyTo ? { replyTo } : {}), to: { name: '', address: result.email }, subject: email.subject, html: email.html, text: email.text });
        result.status = info.rejected?.length ? 'rejected' : 'sent';
      } catch (error) {
        const { status, stop } = outcome(error);
        result.status = status; stopped ||= !!stop;
        onError(error);
      }
    }
  };
  const expired = new Promise(resolve => { timer = setTimeout(() => { stopped = true; resolve(); }, deadlineMs); });
  try { await Promise.race([Promise.all([work(), work(), work()]), expired]); }
  finally { clearTimeout(timer); transport.close(); }
  return results.map(result => ({ ...result }));
}
