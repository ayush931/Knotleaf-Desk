import { containsLink, removeHidden } from "@/lib/emailRules.mjs";
import { INVITE_NOTE_LIMIT, INVITE_RECIPIENT_LIMIT, parseInviteAddresses } from "@/lib/inviteRules";
import { roomInvitePath } from "@/lib/shortRoomCode";
import { validRoomId } from "./database.mjs";
import { emailLine } from "./email-layout.mjs";
import { renderInviteEmail } from "./invite-email.mjs";
import { createMemoryInviteCounter, inviteWindows, recipientKey, verificationWindows } from "./invite-limits.mjs";
import { createMailTransport, deliverMail } from "./mailer.mjs";
import { readLimitedBody } from "./request-body";
import { smtpSettings } from "./smtp.mjs";

const BODY_LIMIT = 20_000;
type Windows = ReturnType<typeof inviteWindows>;
interface InviteUser { id: string; name: string; email: string; emailVerified?: boolean }
interface InviteStore {
  verifyHost(id: string, token: unknown): Promise<boolean>;
  details(id: string): Promise<{ title: string; expiresAt: string | Date } | null>;
  reserveInvites?(windows: Windows): Promise<Windows[number] | null>;
}
export interface InviteDependencies {
  allowedOrigins: Set<string>;
  /** Configured public address. Never taken from the request: Host and Origin headers can be forged. */
  baseURL: string;
  accounts: boolean;
  getUser(headers: Headers): Promise<InviteUser | null>;
  /** The account signing secret, used only to key recipient counts. */
  getSecret(): Promise<string>;
  sendVerification(headers: Headers, email: string, callbackPath: string): Promise<unknown>;
  store: InviteStore | null;
  env?: Record<string, string | undefined>;
  createTransport?: typeof createMailTransport;
  now?: () => number;
}
const countInMemory = createMemoryInviteCounter();
const reply = (status: number, data: object, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
const fail = (status: number, code: string, error: string, headers?: Record<string, string>) => reply(status, { code, error }, headers);

export async function inviteStatus(request: Request, deps: InviteDependencies) {
  const user = deps.accounts ? await deps.getUser(request.headers).catch(() => null) : null;
  return reply(200, { configured: !!smtpSettings(deps.env), accounts: deps.accounts, supported: !!deps.store, signedIn: !!user, verified: user?.emailVerified === true });
}

export async function handleInvite(request: Request, deps: InviteDependencies) {
  // Everything that can refuse a stranger comes before the body is read.
  const origin = request.headers.get("origin");
  if (!origin || !deps.allowedOrigins.has(origin)) return fail(403, "ORIGIN", "Send invitations from this website.");
  if (!deps.accounts) return fail(503, "ACCOUNTS_UNAVAILABLE", "Email invitations need accounts, which are not set up on this site.");
  let user: InviteUser | null;
  try { user = await deps.getUser(request.headers); } catch { return fail(503, "ACCOUNTS_UNAVAILABLE", "Could not check your account. Try again shortly."); }
  if (!user) return fail(401, "SIGNED_OUT", "Sign in to email invitations.");

  let body: Record<string, unknown>;
  try {
    const raw = await readLimitedBody(request, BODY_LIMIT);
    if (raw === null) return fail(413, "TOO_LARGE", "This invitation is too large to send.");
    body = JSON.parse(raw);
  } catch { return fail(400, "INVALID", "Invalid invitation."); }
  if (!body || typeof body !== "object" || !validRoomId(body.roomId)) return fail(400, "INVALID", "Invalid invitation.");
  const roomId = String(body.roomId).toLowerCase(), { store } = deps, now = (deps.now ?? Date.now)();
  const reserve = store?.reserveInvites?.bind(store) ?? countInMemory;
  /** One message for every limit: naming it would show how often other people emailed an address. */
  const limited = (window: Windows[number]) => fail(429, "LIMIT", "The limit for these emails has been reached. Try again later, or copy the link instead.", { "Retry-After": String(Math.max(1, Math.ceil((window.end - now) / 1000))) });

  if (body.action === "verify") {
    if (user.emailVerified) return reply(200, { verified: true });
    if (!smtpSettings(deps.env)) return fail(503, "EMAIL_UNAVAILABLE", "Email is not set up on this site. Copy the link instead.");
    try {
      const refused = await reserve(verificationWindows({ recipient: recipientKey(user.email, await deps.getSecret()), now }));
      if (refused) return limited(refused);
      await deps.sendVerification(request.headers, user.email, roomInvitePath(roomId));
      return reply(200, { verified: false });
    } catch { return fail(503, "UNAVAILABLE", "Could not send the verification email. Try again shortly."); }
  }

  const { action, kind } = body, note = typeof body.note === "string" ? cleanNote(body.note) : "";
  if ((action !== "preview" && action !== "send") || (kind !== "invite" && kind !== "reminder") || (body.note !== undefined && typeof body.note !== "string"))
    return fail(400, "INVALID", "Invalid invitation.");
  if (action === "send" && user.emailVerified !== true) return fail(403, "UNVERIFIED", "Confirm your email address before sending invitations.");
  if (note.length > INVITE_NOTE_LIMIT) return fail(400, "NOTE", `Keep your note under ${INVITE_NOTE_LIMIT} characters.`);
  if (containsLink(note)) return fail(400, "NOTE", "Remove links and web addresses from your note. The email already includes the board link.");
  let recipients: string[] = [];
  if (action === "send") {
    if (!Array.isArray(body.recipients) || body.recipients.length > 100 || !body.recipients.every(item => typeof item === "string")) return fail(400, "RECIPIENTS", "Enter at least one email address.");
    const { emails, invalid } = parseInviteAddresses(body.recipients);
    if (invalid.length) return fail(400, "RECIPIENTS", "Check the email addresses. At least one is not valid.");
    if (!emails.length) return fail(400, "RECIPIENTS", "Enter at least one email address.");
    if (emails.length > INVITE_RECIPIENT_LIMIT) return fail(400, "RECIPIENTS", `Send to up to ${INVITE_RECIPIENT_LIMIT} people at a time.`);
    recipients = emails;
  }

  if (!store) return fail(503, "UNSUPPORTED", "This site can’t confirm who hosts a room, so it can’t email invitations. Copy the link instead.");
  try {
    const room = await store.details(roomId);
    if (!room) return fail(410, "EXPIRED", "This room expired or no longer exists.");
    if (!(await store.verifyHost(roomId, body.hostToken))) return fail(403, "NOT_HOST", "Only the person who created this room can email invitations.");
    const verified = user.emailVerified === true;
    const email = renderInviteEmail({
      // An unverified address could belong to someone else, so a preview leaves it out.
      kind, note, senderName: user.name, senderEmail: verified ? user.email : undefined,
      boardTitle: room.title.replace(/ · shared$/, ""),
      url: new URL(roomInvitePath(roomId), deps.baseURL).href, expiresAt: room.expiresAt,
    });
    if (action === "preview") return reply(200, { subject: email.subject, html: email.html });

    const settings = smtpSettings(deps.env);
    if (!settings) return fail(503, "EMAIL_UNAVAILABLE", "Email is not set up on this site. Copy the link instead.");
    const secret = await deps.getSecret(), inboxes = new Map<string, string>();
    for (const address of recipients) { const key = recipientKey(address, secret); if (!inboxes.has(key)) inboxes.set(key, address); }
    // Aliases of one inbox get one email. The count covers only what this sender typed.
    const combined = recipients.length - inboxes.size;
    const refused = await reserve(inviteWindows({ userId: user.id, roomId, recipients: [...inboxes.keys()], now }));
    if (refused) return limited(refused);

    const results = await deliverMail({
      transport: (deps.createTransport ?? createMailTransport)(settings), from: settings.from, email, recipients: [...inboxes.values()],
      replyTo: { name: emailLine(user.name, 60), address: user.email },
      // Codes only: SMTP errors can contain addresses and account details.
      onError: (error: { code?: string; responseCode?: number }) => console.error("Invitation email failed", { code: error?.code, responseCode: error?.responseCode }),
    });
    return reply(200, { results, combined });
  } catch {
    return fail(503, "UNAVAILABLE", "Could not send invitations right now. Try again shortly.");
  }
}
function cleanNote(note: string) {
  return removeHidden(note.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]/gu, " ")).replace(/\n{3,}/g, "\n\n").trim();
}
