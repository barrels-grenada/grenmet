import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import type { GoogleSignInFailure } from "@/lib/google-failure";
import { classifyGoogleFailure, failureForOutcome } from "@/lib/google-failure";
import { hostCookieDeletion, hostCookieName } from "@/lib/host-cookie";
import {
  googleComplete,
  googleFinish,
  modernCookieOptions,
} from "@/lib/modern-auth";
import { passkeyUpgradeDestination } from "@/lib/passkey-offer";
import { reportError } from "@/lib/report-error";
import { returnForAccount } from "@/lib/return-for-account";
import { getSafeReturnTo } from "@/lib/return-to";
import { writeSessionCookie } from "@/lib/session";

/** The styled page that explains the failure and offers the next steps. */
const FAILURE_PAGE = "/google/sign-in-failed";

function callbackRedirect(destination: URL): NextResponse {
  return NextResponse.redirect(destination, {
    headers: { "Cache-Control": "no-store" },
  });
}

function failureRedirect(reason: GoogleSignInFailure): NextResponse {
  // One line with the fixed reason only, so each cause can be counted.
  process.stdout.write(`auth-google sign-in failed reason=${reason}\n`);
  const destination = new URL(FAILURE_PAGE, env.AUTH_APP_URL);
  destination.searchParams.set("reason", reason);
  return callbackRedirect(destination);
}

export async function GET(request: NextRequest) {
  const jar = await cookies();
  // Only the `__Host-` cookie counts: honouring the old bare name would let a sibling
  // subdomain plant a binding (#3133). A sign-in begun before this deploy lands on the
  // "expired" page once; the 10-minute binding makes that a retry, not a loss.
  const binding = jar.get(hostCookieName("google_binding"))?.value;
  jar.delete(hostCookieDeletion("google_binding"));
  jar.delete("google_binding");
  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const state = params.get("state");
  // Expected outcomes, so nothing is reported. Google's `error` text is never echoed.
  if (params.get("error") === "access_denied" || !code) {
    return failureRedirect("cancelled");
  }
  if (!binding) {
    return failureRedirect("expired");
  }
  if (!state) {
    return failureRedirect("failed");
  }
  try {
    const result = await googleComplete({
      code,
      state,
      browser_binding: createHash("sha256").update(binding).digest("hex"),
    });
    if (result.requires_totp) {
      // Two-step is on: only now does the person see a page, to give the code.
      jar.set(
        hostCookieName("google_challenge"),
        result.challenge,
        modernCookieOptions
      );
      const destination = new URL("/google/confirm", env.AUTH_APP_URL);
      destination.searchParams.set("mfa", "1");
      return callbackRedirect(destination);
    }
    // No code needed: finish here and go straight back to the app.
    const returnTo = getSafeReturnTo(
      jar.get(hostCookieName("google_return"))?.value
    );
    const finished = await googleFinish({ challenge: result.challenge });
    jar.delete(hostCookieDeletion("google_challenge"));
    jar.delete(hostCookieDeletion("google_return"));
    await writeSessionCookie(
      finished.session_token,
      finished.session_expires_at
    );
    // Once per browser, and only to an account with no passkey (ADR-0082): the same
    // decision as after an emailed code.
    const target = returnForAccount(returnTo, finished.user.id);
    const upgrade = await passkeyUpgradeDestination(
      finished.access_token,
      target
    );
    return callbackRedirect(
      new URL(upgrade ?? target ?? "/", env.AUTH_APP_URL)
    );
  } catch (error) {
    const outcome = classifyGoogleFailure(error);
    if (outcome === "unexpected") {
      reportError(error, "auth-google");
    }
    return failureRedirect(failureForOutcome(outcome));
  }
}
