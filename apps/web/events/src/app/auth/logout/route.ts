import {
  clearSessionCookie,
  isSameOrigin,
  logoutSession,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { authConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const sessionToken = await readSessionCookie(authConfig);
  if (sessionToken) {
    try {
      await logoutSession(authConfig, sessionToken);
    } catch (error) {
      // The cookie is cleared regardless; a stale server session expires itself.
      reportError(error, "events-logout");
    }
  }
  await clearSessionCookie(authConfig);
  return NextResponse.json({ ok: true });
}
