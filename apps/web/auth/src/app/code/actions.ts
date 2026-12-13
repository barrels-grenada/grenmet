"use server";

import {
  messageSchema,
  sessionLoginResponseSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import type { EmailCodeState } from "@/app/actions-types";
import { getAuthConfig } from "@/lib/auth-config";
import { EMAIL_CODE_RESEND_SECONDS } from "@/lib/email-code";
import { passkeyUpgradeDestination } from "@/lib/passkey-offer";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo } from "@/lib/return-to";
import { isAuthApiError, writeSessionCookie } from "@/lib/session";
import { currentTermsVersions } from "@/lib/terms-versions";

const MFA_REQUIRED = "Two-factor authentication code required or invalid";
// The API's generic Turnstile refusal (src/turnstile.py), the same for every address.
const VERIFICATION_FAILED = "Verification failed";

function read(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** Ask the API to email a code; the Turnstile token goes along when the page has one. */
async function sendCode(
  email: string,
  turnstileToken: string,
  previous: EmailCodeState
): Promise<EmailCodeState> {
  try {
    const versions = await currentTermsVersions();
    await authApiFetch(
      getAuthConfig(),
      "/auth/email-code/start",
      messageSchema,
      {
        // Continuing is the agreement: the versions the agreement line names are
        // recorded when the code creates a new account (#3419, #3444).
        body: turnstileToken
          ? { email, turnstile_token: turnstileToken, ...versions }
          : { email, ...versions },
        method: "POST",
      }
    );
  } catch (error) {
    if (isAuthApiError(error) && error.detail === VERIFICATION_FAILED) {
      // The API asks for the check only on a risk signal. With no token sent,
      // this is the first ask: show the widget, no error. With a token, it was
      // refused: say so, and keep the widget.
      return {
        email,
        error: turnstileToken
          ? "We couldn't confirm this request came from a person. Try again."
          : null,
        needsCheck: true,
        step: previous.step,
      };
    }
    reportError(error, "auth-email-code");
    return {
      email,
      error: "We couldn't send a code. Try again in a moment.",
      step: "email",
    };
  }
  return {
    email,
    error: null,
    ...(previous.needsCheck ? { needsCheck: true } : {}),
    resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS,
    step: "code",
  };
}

/** Sign in to the Barrels account with an emailed code (ADR-0017). */
export async function emailCodeAction(
  previous: EmailCodeState,
  formData: FormData
): Promise<EmailCodeState> {
  const email = read(formData, "email").toLowerCase();
  const code = read(formData, "code");
  const totpCode = read(formData, "totp_code");
  const returnTo = getSafeReturnTo(read(formData, "returnTo"));
  if (!email) {
    return { email, error: "Enter your email address.", step: "email" };
  }

  if (!code) {
    return await sendCode(email, read(formData, "turnstile_token"), previous);
  }

  let accessToken: string | null = null;
  try {
    const session = await authApiFetch(
      getAuthConfig(),
      "/auth/email-code/verify",
      sessionLoginResponseSchema,
      {
        body: { email, code, totp_code: totpCode || null },
        method: "POST",
      }
    );
    await writeSessionCookie(session.session_token, session.session_expires_at);
    accessToken = session.access_token;
  } catch (error) {
    if (isAuthApiError(error) && error.detail === MFA_REQUIRED) {
      return {
        email,
        error: totpCode ? "That authenticator code was not accepted." : null,
        step: "mfa",
      };
    }
    if (isAuthApiError(error) && error.status < 500) {
      return { email, error: error.detail, step: "code" };
    }
    reportError(error, "auth-email-code");
    return {
      email,
      error:
        "The auth service is unavailable right now. Try again in a moment.",
      step: previous.step,
    };
  }
  // Once per browser, and only to an account with no passkey (ADR-0082).
  const upgrade = accessToken
    ? await passkeyUpgradeDestination(accessToken, returnTo)
    : null;
  redirect(upgrade ?? returnTo ?? "/");
}
