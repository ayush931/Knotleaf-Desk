import { INVITE_NOTE_LIMIT, INVITE_RECIPIENT_LIMIT, parseInviteAddresses } from "@/lib/inviteRules";
import { roomInvitePath } from "@/lib/shortRoomCode";
import { validRoomId } from "./database.mjs";
import { inviteLine, renderInviteEmail } from "./invite-email.mjs";
import { createMemoryInviteCounter, inviteWindows } from "./invite-limits.mjs";
import { createInviteTransport, deliverInvites, smtpSettings } from "./invite-mailer.mjs";

const BODY_LIMIT = 20_000;
type Windows = ReturnType<typeof inviteWindows>;
interface InviteUser { id: string; name: string; email: string; emailVerified?: boolean }
interface InviteStore {
  verifyHost(id: string, token: unknown): Promise<boolean>;
  details(id: string): Promise<{ title: string; expiresAt: string | Date } | null>;
  reserveInvites?(windows: Windows, amount: number): Promise<Windows[number] | null>;
}
export interface InviteDependencies {
  allowedOrigins: Set<string>;
  /** Configured public address. Never taken from the request: Host and Origin headers can be forged. */
  baseURL: string;
  accounts: boolean;
  getUser(headers: Headers): Promise<InviteUser | null>;
  store: InviteStore | null;
  env?: Record<string, string | undefined>;
  createTransport?: typeof createInviteTransport;
  now?: () => number;
}
const countInMemory = createMemoryInviteCounter();
const reply = (status: number, data: object, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
const fail = (status: number, code: string, error: string, headers?: Record<string, string>) => reply(status, { code, error }, headers);

export async function inviteStatus(request: Request, deps: InviteDependencies) {
  const user = deps.accounts ? await deps.getUser(request.headers).catch(() => null) : null;
  return reply(200, { configured: !!smtpSettings(deps.env), accounts: deps.accounts, supported: !!deps.store, signedIn: !!user });
}

export async function handleInvite(request: Request, deps: InviteDependencies) {
  const origin = request.headers.get("origin");
  if (!origin || !deps.allowedOrigins.has(origin)) return fail(403, "ORIGIN", "Send invitations from this website.");
  const raw = await request.text();
  if (Buffer.byteLength(raw) > BODY_LIMIT) return fail(413, "TOO_LARGE", "This invitation is too large to send.");
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return fail(400, "INVALID", "Invalid invitation."); }
  if (!body || typeof body !== "object") return fail(400, "INVALID", "Invalid invitation.");

  if (!deps.accounts) return fail(503, "ACCOUNTS_UNAVAILABLE", "Email invitations need accounts, which are not set up on this site.");
  let user: InviteUser | null;
  try { user = await deps.getUser(request.headers); } catch { return fail(503, "ACCOUNTS_UNAVAILABLE", "Could not check your account. Try again shortly."); }
  if (!user) return fail(401, "SIGNED_OUT", "Sign in to email invitations.");

  const { action, kind } = body, note = typeof body.note === "string" ? cleanNote(body.note) : "";
  if ((action !== "preview" && action !== "send") || (kind !== "invite" && kind !== "reminder") || !validRoomId(body.roomId) || (body.note !== undefined && typeof body.note !== "string"))
    return fail(400, "INVALID", "Invalid invitation.");
  if (note.length > INVITE_NOTE_LIMIT) return fail(400, "NOTE", `Keep your note under ${INVITE_NOTE_LIMIT} characters.`);
  let recipients: string[] = [];
  if (action === "send") {
    if (!Array.isArray(body.recipients) || body.recipients.length > 100 || !body.recipients.every(item => typeof item === "string")) return fail(400, "RECIPIENTS", "Enter at least one email address.");
    const { emails, invalid } = parseInviteAddresses(body.recipients);
    if (invalid.length) return fail(400, "RECIPIENTS", "Check the email addresses. At least one is not valid.");
    if (!emails.length) return fail(400, "RECIPIENTS", "Enter at least one email address.");
    if (emails.length > INVITE_RECIPIENT_LIMIT) return fail(400, "RECIPIENTS", `Send to up to ${INVITE_RECIPIENT_LIMIT} people at a time.`);
    recipients = emails;
  }

  const { store } = deps, roomId = String(body.roomId).toLowerCase();
  if (!store) return fail(503, "UNSUPPORTED", "This site can’t confirm who hosts a room, so it can’t email invitations. Copy the link instead.");
  try {
    const room = await store.details(roomId);
    if (!room) return fail(410, "EXPIRED", "This room expired or no longer exists.");
    if (!(await store.verifyHost(roomId, body.hostToken))) return fail(403, "NOT_HOST", "Only the person who created this room can email invitations.");
    const email = renderInviteEmail({
      kind, note, senderName: user.name, senderEmail: user.emailVerified ? user.email : undefined,
      boardTitle: inviteLine(room.title, 300).replace(/ · shared$/, ""),
      url: new URL(roomInvitePath(roomId), deps.baseURL).href, expiresAt: room.expiresAt,
    });
    if (action === "preview") return reply(200, { subject: email.subject, html: email.html });

    const settings = smtpSettings(deps.env);
    if (!settings) return fail(503, "EMAIL_UNAVAILABLE", "Email is not set up on this site. Copy the link instead.");
    const now = (deps.now ?? Date.now)();
    const refused = await (store.reserveInvites?.bind(store) ?? countInMemory)(inviteWindows({ userId: user.id, roomId, now }), recipients.length);
    if (refused) return fail(429, "LIMIT", limitMessage(refused.scope, refused.end - refused.start), { "Retry-After": String(Math.max(1, Math.ceil((refused.end - now) / 1000))) });

    const results = await deliverInvites({
      transport: (deps.createTransport ?? createInviteTransport)(settings), from: settings.from, email, recipients,
      // An unverified address could belong to someone else, so it is neither shown nor used for replies.
      replyTo: user.emailVerified ? { name: inviteLine(user.name, 60), address: user.email } : undefined,
      // Codes only: SMTP errors can contain addresses and account details.
      onError: (error: { code?: string; responseCode?: number }) => console.error("Invitation email failed", { code: error?.code, responseCode: error?.responseCode }),
    });
    return reply(200, { results });
  } catch {
    return fail(503, "UNAVAILABLE", "Could not send invitations right now. Try again shortly.");
  }
}
function cleanNote(note: string) {
  return note.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]/gu, " ").replace(/[\u202a-\u202e\u2066-\u2069]/g, "").replace(/\n{3,}/g, "\n\n").trim();
}
function limitMessage(scope: string, window: number) {
  const when = window > 60 * 60 * 1000 ? "Try again tomorrow" : "Try again in an hour";
  if (scope === "site") return `This site has reached its daily email limit. ${when}, or copy the link instead.`;
  return `${scope === "room" ? "This room has" : "You have"} reached the limit for email invitations. ${when}, or copy the link instead.`;
}
