import {
  clearSessionCookie,
  clearSessionCookieOnResponse,
  getRequestOrigin,
  isSameOrigin,
  logoutSession,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { authConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

const FORM_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data"];

/** Signs out of this device, every Barrels app included; other devices stay signed in. */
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
  // The shell's Sign out is a plain form post: send that browser home. The
  // community button calls this with fetch and no form body, and gets JSON.
  const contentType = request.headers.get("content-type") ?? "";
  if (FORM_TYPES.some((type) => contentType.startsWith(type))) {
    const response = NextResponse.redirect(
      new URL("/", getRequestOrigin(request.headers)),
      303
    );
    clearSessionCookieOnResponse(authConfig, response);
    return response;
  }
  await clearSessionCookie(authConfig);
  return NextResponse.json({ ok: true });
}
