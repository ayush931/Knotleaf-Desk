import { createTransport } from 'nodemailer';

export const createMailTransport = settings => createTransport(settings.transport);

/** Whether an attempt reached the point where the server may already have accepted the message. */
function outcome(error) {
  // 4xx means try later (greylisting, full mailbox), so only a permanent refusal blames the address.
  if (error?.code === 'EENVELOPE' && error.command === 'RCPT TO') return { status: error.responseCode >= 500 ? 'rejected' : 'failed' };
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
export async function deliverMail({ transport, from, replyTo, email, recipients, deadlineMs = 45000, onError = () => {} }) {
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
