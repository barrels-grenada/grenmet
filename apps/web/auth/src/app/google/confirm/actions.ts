"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { hostCookieDeletion, hostCookieName } from "@/lib/host-cookie";
import { googleFinish } from "@/lib/modern-auth";
import { passkeyUpgradeDestination } from "@/lib/passkey-offer";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo } from "@/lib/return-to";
import { isAuthApiError, writeSessionCookie } from "@/lib/session";

export async function completeGoogle(
  _state: string,
  form: FormData
): Promise<string> {
  const jar = await cookies();
  const challenge = jar.get(hostCookieName("google_challenge"))?.value;
  const returnTo = getSafeReturnTo(
    jar.get(hostCookieName("google_return"))?.value
  );
  if (!challenge) return "Sign-in expired. Start Google sign-in again.";
  let accessToken: string | null = null;
  try {
    const result = await googleFinish({
      challenge,
      totp_code: String(form.get("totp_code") ?? ""),
    });
    jar.delete(hostCookieDeletion("google_challenge"));
    jar.delete(hostCookieDeletion("google_return"));
    await writeSessionCookie(result.session_token, result.session_expires_at);
    accessToken = result.access_token;
  } catch (error) {
    reportError(error, "auth-google");
    return isAuthApiError(error)
      ? error.detail
      : "Sign-in failed. Start again.";
  }
  // Same one-time offer as after an emailed code (ADR-0082).
  const upgrade = accessToken
    ? await passkeyUpgradeDestination(accessToken, returnTo)
    : null;
  redirect(upgrade ?? returnTo ?? "/");
}
