import type { NextRequest } from "next/server";
/** Origins allowed to change data: this deployment plus its configured public addresses. */
export function requestOrigins(request: NextRequest, ...configured: string[]) {
  const allowed = new Set([request.nextUrl.origin]);
  for (const value of [process.env.NEXT_PUBLIC_APP_URL, ...configured]) {
    if (!value) continue;
    try { allowed.add(new URL(value).origin); } catch { /* Ignore invalid configuration. */ }
  }
  return allowed;
}
