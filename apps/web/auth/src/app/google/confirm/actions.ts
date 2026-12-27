"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { hostCookieDeletion, hostCookieName } from "@/lib/host-cookie";
import { googleFinish } from "@/lib/modern-auth";
import { passkeyUpgradeDestination } from "@/lib/passkey-offer";
import { reportError } from "@/lib/report-error";
import { returnForAccount } from "@/lib/return-for-account";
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
  let result: Awaited<ReturnType<typeof googleFinish>>;
  try {
    result = await googleFinish({
      challenge,
      totp_code: String(form.get("totp_code") ?? ""),
    });
    jar.delete(hostCookieDeletion("google_challenge"));
    jar.delete(hostCookieDeletion("google_return"));
    await writeSessionCookie(result.session_token, result.session_expires_at);
  } catch (error) {
    reportError(error, "auth-google");
    return isAuthApiError(error)
      ? error.detail
      : "Sign-in failed. Start again.";
  }
  // Same one-time offer as after an emailed code (ADR-0082).
  const destination = returnForAccount(returnTo, result.user.id);
  const upgrade = await passkeyUpgradeDestination(
    result.access_token,
    destination
  );
  redirect(upgrade ?? destination ?? "/");
}
