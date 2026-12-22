import { isEmailAddress } from '../lib/emailRules.mjs';
/** Returns null unless every setting needed to send is present, so the app can say email is not set up.
 * @param {Record<string, string | undefined>} [env] */
export function smtpSettings(env = process.env) {
  const host = env.SMTP_HOST?.trim(), user = env.SMTP_USER?.trim(), pass = env.SMTP_PASS;
  const sender = (env.SMTP_FROM?.trim() || user || '').match(/^(?:"?([^"<>]*?)"?\s*<([^<>\s]+)>|(\S+))$/);
  const address = sender?.[2] || sender?.[3], port = Number(env.SMTP_PORT?.trim() || 587);
  if (!host || !isEmailAddress(address) || !!user !== !!pass || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const local = ['localhost', '127.0.0.1', '::1'].includes(host), secure = port === 465;
  return {
    from: { name: sender?.[1]?.trim() || 'Knotleaf Desk', address },
    transport: {
      host, port, secure,
      requireTLS: !secure && !local,
      ...(user ? { auth: { user, pass } } : {}),
      // A dropped connection may follow a delivered message, so never resend automatically.
      pool: true, maxConnections: 3, maxRequeues: 0,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      disableFileAccess: true, disableUrlAccess: true,
    },
  };
}
