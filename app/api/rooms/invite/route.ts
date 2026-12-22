import { requestOrigins } from "@/server/request-origins";
import { authConfiguration, getDeskAuth } from "@/server/auth.mjs";
import { hostRoomStore } from "@/server/shared-room-store.mjs";
import { handleInvite, inviteStatus, type InviteDependencies } from "@/server/room-invites";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function dependencies(request: NextRequest): InviteDependencies {
  const { enabled, baseURL } = authConfiguration();
  return {
    allowedOrigins: requestOrigins(request, baseURL),
    baseURL,
    accounts: enabled,
    getUser: async headers => (await (await getDeskAuth()).auth.api.getSession({ headers }))?.user ?? null,
    getSecret: async () => (await (await getDeskAuth()).auth.$context).secret,
    sendVerification: async (headers, email, callbackURL) => (await getDeskAuth()).auth.api.sendVerificationEmail({ headers, body: { email, callbackURL } }),
    store: hostRoomStore(),
  };
}
export const GET = (request: NextRequest) => inviteStatus(request, dependencies(request));
export const POST = (request: NextRequest) => handleInvite(request, dependencies(request));
