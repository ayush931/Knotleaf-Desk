import { isEmailAddress } from "./emailRules.mjs";
/** Limits and parsing shared by the invitation form and the endpoint that enforces them. */
export const INVITE_RECIPIENT_LIMIT = 10;
export const INVITE_NOTE_LIMIT = 500;
export type InviteKind = "invite" | "reminder";
export type InviteStatus = "sent" | "rejected" | "failed" | "unconfirmed";
export interface InviteResult { email: string; status: InviteStatus }

/** Split what people paste (commas, semicolons, spaces or new lines), keeping the first of each duplicate. */
export function parseInviteAddresses(input: string | string[]): { emails: string[]; invalid: string[] } {
  const parts = (Array.isArray(input) ? input : input.split(/[\s,;]+/)).filter(Boolean), seen = new Set<string>();
  const emails: string[] = [], invalid: string[] = [];
  for (const part of parts) {
    if (!isEmailAddress(part)) { invalid.push(part); continue; }
    const key = part.toLowerCase();
    if (!seen.has(key)) { seen.add(key); emails.push(part); }
  }
  return { emails, invalid };
}
