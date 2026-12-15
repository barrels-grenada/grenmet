"use server";

import { sessionLoginResponseSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth-config";
import { clearCodeBrowser, readCodeBrowser } from "@/lib/code-link-cookies";
import { passkeyUpgradeDestination } from "@/lib/passkey-offer";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo } from "@/lib/return-to";
import { isAuthApiError, writeSessionCookie } from "@/lib/session";

const MFA_REQUIRED = "Two-factor authentication code required or invalid";
const OTHER_DEVICE = "other_device";

function field(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function back(token: string, error: string): never {
  redirect(`/code/link?${new URLSearchParams({ error, token })}`);
}

/** What the link page says for a refusal; anything unexpected is reported. */
function failureCode(error: unknown, sentTotp: boolean): string {
  if (!isAuthApiError(error) || error.status >= 500) {
    reportError(error, "auth-code-link");
    return "failed";
  }
  if (error.detail === MFA_REQUIRED) return sentTotp ? "mfa-wrong" : "mfa";
  if (error.status === 403 && error.detail.startsWith(OTHER_DEVICE)) {
    return OTHER_DEVICE;
  }
  return "invalid";
}

/**
 * The Continue button of a code email (#3976). Opening the link only shows the
 * button (mail scanners open links); this POST signs in. The browser that asked for
 * the code presents its cookie value, so another device is refused and the link
 * stays usable on the right one.
 */
export async function linkSignInAction(formData: FormData): Promise<never> {
  const token = field(formData, "token");
  const totpCode = field(formData, "totp_code");
  if (!token) redirect("/code/link?error=invalid");
  const { nonce, returnTo } = await readCodeBrowser();

  let accessToken: string | null = null;
  try {
    const session = await authApiFetch(
      getAuthConfig(),
      "/auth/email-code/link",
      sessionLoginResponseSchema,
      {
        body: {
          browser_nonce: nonce,
          token,
          totp_code: totpCode || null,
        },
        method: "POST",
      }
    );
    await writeSessionCookie(session.session_token, session.session_expires_at);
    await clearCodeBrowser();
    accessToken = session.access_token;
  } catch (error) {
    back(token, failureCode(error, totpCode !== ""));
  }
  const destination = getSafeReturnTo(returnTo);
  const upgrade = accessToken
    ? await passkeyUpgradeDestination(accessToken, destination)
    : null;
  redirect(upgrade ?? destination ?? "/");
}
