"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff, Mail, Send } from "lucide-react";
import { authClient } from "@/lib/authClient";
import { INVITE_NOTE_LIMIT, INVITE_RECIPIENT_LIMIT, parseInviteAddresses, type InviteKind, type InviteResult } from "@/lib/inviteRules";
import { getRoomHostAccess } from "@/lib/roomAccess";
import { AccountButton } from "./AccountButton";

interface Status { configured: boolean; accounts: boolean; supported: boolean; signedIn: boolean }
const ENDPOINT = "/api/rooms/invite";
const field = "mt-1 block w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 disabled:opacity-50";
const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-neutral-700 px-3 py-2 text-sm text-neutral-300 hover:bg-neutral-800 disabled:opacity-50";
const OUTCOMES = {
  sent: "Sent",
  rejected: "The mail server refused this address. Check it for typos.",
  failed: "Not sent. Try again shortly.",
  unconfirmed: "Not confirmed. It may have arrived, so ask before sending again.",
};

/** Lets the host email a room link. The server checks the account, the host and every limit again. */
export function EmailInvites({ roomId, active }: { roomId: string; active: boolean }) {
  const [status, setStatus] = useState<Status | "error" | null>(null);
  const [host, setHost] = useState<string>();
  const check = useCallback(async (signal?: AbortSignal) => {
    const token = getRoomHostAccess(roomId);
    let next: Status | "error" | null = null;
    if (token) {
      try {
        const response = await fetch(ENDPOINT, { cache: "no-store", signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]) });
        if (!response.ok) throw new Error();
        next = await response.json();
      } catch { next = "error"; }
    }
    if (signal?.aborted) return;
    setHost(token ?? ""); setStatus(next);
  }, [roomId]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => check(controller.signal));
    return () => controller.abort();
  }, [active, check]);

  const id = useId();
  return <section aria-labelledby={`${id}-title`} className="space-y-3 rounded-lg border border-neutral-700 p-3">
    <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-medium text-neutral-200"><Mail aria-hidden="true" className="h-4 w-4 text-neutral-400" />Invite by email</h3>
    {host === undefined ? <Message>Checking email settings…</Message>
      : !host ? <Message>Only the person who created this room can email invitations, from the browser they created it in. You can still copy the link above.</Message>
      : status === "error" || !status ? <><Message>Could not check email settings.</Message><button type="button" className={secondary} onClick={() => void check()}>Try again</button></>
      : !status.configured ? <Message>Email is not set up on this site. Copy the link above and send it yourself.</Message>
      : !status.supported ? <Message>This site can’t confirm who hosts a room, so it can’t email invitations. Copy the link above instead.</Message>
      : !status.accounts ? <Message>Emailing invitations needs an account, and accounts are not set up on this site. Copy the link above instead.</Message>
      : !status.signedIn ? <SignIn onSignedIn={check} />
      : <InviteForm roomId={roomId} hostToken={host} onSignedOut={() => setStatus({ ...status, signedIn: false })} />}
  </section>;
}
function Message({ children }: { children: React.ReactNode }) {
  return <p role="status" className="text-xs leading-relaxed text-neutral-400">{children}</p>;
}
function SignIn({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const { data: session } = authClient.useSession(), userId = session?.user?.id;
  useEffect(() => { if (userId) void Promise.resolve().then(() => onSignedIn()); }, [userId, onSignedIn]);
  return <><Message>Sign in to email this link. Invitations show your name.</Message><AccountButton /></>;
}

function InviteForm({ roomId, hostToken, onSignedOut }: { roomId: string; hostToken: string; onSignedOut: () => void }) {
  const id = useId();
  const [recipients, setRecipients] = useState(""), [note, setNote] = useState(""), [kind, setKind] = useState<InviteKind>("invite");
  const [busy, setBusy] = useState<"" | "preview" | "send">(""), [error, setError] = useState(""), [invalid, setInvalid] = useState(false);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null), [results, setResults] = useState<InviteResult[]>([]);
  const pending = useRef<AbortController | null>(null), addresses = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const local = typeof window !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const refuse = (message: string) => { setError(message); setInvalid(true); setResults([]); addresses.current?.focus(); };

  const request = async (action: "preview" | "send", emails?: string[]) => {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    setBusy(action); setError(""); setInvalid(false); setResults([]);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, kind, roomId, hostToken, note, ...(emails ? { recipients: emails } : {}) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
      });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (response.status === 401) { onSignedOut(); return; }
      if (!response.ok) {
        const message = typeof data?.error === "string" ? data.error : "Email is unavailable right now. Try again shortly.";
        if (data?.code === "RECIPIENTS") refuse(message); else setError(message);
        return;
      }
      if (action === "preview") setPreview(data);
      else {
        const outcome = data.results as InviteResult[];
        setResults(outcome); setPreview(null);
        // Keep only people who can safely be tried again.
        setRecipients(outcome.filter(item => item.status === "rejected" || item.status === "failed").map(item => item.email).join("\n"));
      }
    } catch {
      if (!controller.signal.aborted) setError(action === "send" ? "Could not confirm whether your emails were sent. Check your connection, and ask before sending again." : "Could not load the preview. Check your connection and try again.");
    } finally { pending.current = null; if (!controller.signal.aborted) setBusy(""); }
  };
  const send = () => {
    const { emails, invalid: bad } = parseInviteAddresses(recipients);
    if (bad.length) refuse(`Check ${bad.length === 1 ? "this address" : "these addresses"}: ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? "…" : ""}`);
    else if (!emails.length) refuse("Enter at least one email address.");
    else if (emails.length > INVITE_RECIPIENT_LIMIT) refuse(`Send to up to ${INVITE_RECIPIENT_LIMIT} people at a time. You entered ${emails.length}.`);
    else void request("send", emails);
  };
  const sent = results.filter(item => item.status === "sent").length, noun = kind === "reminder" ? "reminder" : "invitation";

  return <form noValidate aria-busy={!!busy} className="space-y-3" onSubmit={event => { event.preventDefault(); send(); }}>
    <fieldset disabled={!!busy} className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-neutral-300">
      <legend className="mb-1 text-xs text-neutral-400">Email type</legend>
      {(["invite", "reminder"] as const).map(value => <label key={value} className="flex items-center gap-2"><input type="radio" name={`${id}-kind`} checked={kind === value} onChange={() => { setKind(value); setPreview(null); }} />{value === "invite" ? "Invitation" : "Reminder"}</label>)}
    </fieldset>
    <div>
      <label htmlFor={`${id}-to`} className="text-xs text-neutral-400">Email addresses</label>
      <textarea ref={addresses} id={`${id}-to`} rows={2} inputMode="email" autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={!!busy} value={recipients} aria-invalid={invalid} aria-describedby={`${id}-to-help${invalid ? ` ${id}-error` : ""}`} onChange={event => { setRecipients(event.target.value); setInvalid(false); setError(""); }} className={`${field} resize-y`} />
      <p id={`${id}-to-help`} className="mt-1 text-[11px] leading-relaxed text-neutral-500">Up to {INVITE_RECIPIENT_LIMIT}, separated by commas or new lines. Each person gets their own email. Addresses aren’t saved{kind === "reminder" ? ", so enter them again" : ""}.</p>
    </div>
    <div>
      <label htmlFor={`${id}-note`} className="text-xs text-neutral-400">Note (optional)</label>
      <textarea id={`${id}-note`} rows={2} maxLength={INVITE_NOTE_LIMIT} disabled={!!busy} value={note} onChange={event => { setNote(event.target.value); setPreview(null); }} className={`${field} resize-y`} />
    </div>
    {local && <p className="text-[11px] leading-relaxed text-neutral-500">This is a localhost address, so the emailed link works only on this computer.</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" aria-expanded={!!preview} disabled={!!busy} onClick={() => preview ? setPreview(null) : void request("preview")} className={secondary}>{preview ? <EyeOff aria-hidden="true" className="h-4 w-4" /> : <Eye aria-hidden="true" className="h-4 w-4" />}{busy === "preview" ? "Loading preview…" : preview ? "Hide preview" : "Preview email"}</button>
      <button type="submit" disabled={!!busy} className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg ui-primary px-3 py-2 text-sm hover:bg-neutral-500 disabled:opacity-50"><Send aria-hidden="true" className="h-4 w-4" />{busy === "send" ? "Sending…" : `Send ${noun}`}</button>
    </div>
    <p id={`${id}-error`} role="alert" className="break-words text-xs text-neutral-300 empty:hidden">{error}</p>
    <div role="status" className="space-y-1 text-xs text-neutral-300 empty:hidden">
      {results.length > 0 && <p className="font-medium">{sent === results.length ? `Sent to ${sent} ${sent === 1 ? "person" : "people"}.` : `Sent to ${sent} of ${results.length} people.`}</p>}
      {sent < results.length && <ul className="space-y-1">{results.map(item => <li key={item.email} className="break-words text-neutral-400"><span className="text-neutral-200">{item.email}</span>: {OUTCOMES[item.status]}</li>)}</ul>}
    </div>
    {preview && <div className="space-y-2">
      <p className="break-words text-xs text-neutral-400">Subject: <span className="text-neutral-200">{preview.subject}</span></p>
      <iframe sandbox="" srcDoc={preview.html} title={`Preview of the ${noun} email`} className="h-96 w-full rounded-lg border border-neutral-700 bg-white" />
    </div>}
  </form>;
}
