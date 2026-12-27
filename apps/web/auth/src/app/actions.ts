"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { ASK_WHEN_SIGNED_IN } from "@/components/ask-when-signed-in";
import { reportError } from "@/lib/report-error";
import { rememberResetReturn, takeResetReturn } from "@/lib/reset-return";
import { returnForAccount } from "@/lib/return-for-account";
import { getRequestedAppName, getSafeReturnTo } from "@/lib/return-to";
import type {
  PasswordResetSignInResponse,
  SessionLoginResponse,
} from "@/lib/session";
import {
  clearSessionCookie,
  createSession,
  isAuthApiError,
  logoutAllSessions,
  logoutSession,
  readSessionCookie,
  requestPasswordRecovery,
  resetPasswordAndSignIn,
  writeSessionCookie,
} from "@/lib/session";
import type { SignedInPerson } from "@/lib/signed-in-person";
import {
  askWhenSomeoneIsSignedIn,
  signedInPerson,
  whoIsSigningInPath,
} from "@/lib/signed-in-person";
import type {
  ForgotPasswordState,
  ResetPasswordState,
  SignInState,
} from "./actions-types";

function readString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

const MFA_REQUIRED_DETAIL =
  "Two-factor authentication code required or invalid";

function describeSignInError(
  error: unknown,
  email: string,
  totpCode: string
): SignInState {
  if (!isAuthApiError(error)) {
    return { error: "Unable to reach the auth service.", email, next: null };
  }
  if (error.detail === MFA_REQUIRED_DETAIL) {
    // The first attempt without a code is the prompt, not a failure.
    return {
      error: totpCode
        ? "That code was not accepted. Try the current code from your authenticator."
        : null,
      email,
      next: "mfa",
    };
  }
  return {
    error: error.detail,
    email,
    next: null,
  };
}

export async function signInAction(
  _previousState: SignInState,
  formData: FormData
): Promise<SignInState> {
  const email = readString(formData, "email");
  const password = readString(formData, "password");
  const returnTo = getSafeReturnTo(readString(formData, "returnTo"));
  const appName = getRequestedAppName(
    readString(formData, "appName"),
    returnTo
  );

  if (
    readString(formData, ASK_WHEN_SIGNED_IN) &&
    !(await askWhenSomeoneIsSignedIn({ email, returnTo }))
  ) {
    return { error: "Unable to reach the auth service.", email, next: null };
  }

  if (!(email && password)) {
    return {
      error: "Email and password are required.",
      email,
      next: null,
    };
  }

  const totpCode = readString(formData, "totp_code");
  let response: SessionLoginResponse;
  try {
    response = await createSession({
      email,
      password,
      totpCode,
      appName,
    });
  } catch (error) {
    reportError(error, "auth-sign-in");
    return describeSignInError(error, email, totpCode);
  }

  try {
    await writeSessionCookie(
      response.session_token,
      response.session_expires_at
    );
  } catch (error) {
    reportError(error, "auth-session");
    return {
      error: "Unable to establish your browser session. Please try again.",
      email,
      next: null,
    };
  }

  redirect(returnForAccount(returnTo, response.user.id) ?? "/");
}

/** Where "Sign out of Barrels on this phone" lands: its own page, never `all=1`. */
const SIGNED_OUT_THIS_DEVICE_PATH = "/signed-out?done=phone" as Route;
const SIGNED_OUT_ALL_PATH = "/signed-out?all=1";

/**
 * Which sessions a sign-out form may end, by the account it was drawn for:
 * - that account is still signed in: what the button says;
 * - another account is signed in now: none, and the person is asked who is
 *   signing in;
 * - nobody is: none are left to end;
 * - unknown (an outage), or the form names no account (a page from before an
 *   update): this browser's session only, whoever it belongs to, so a sign-out is
 *   never refused and never reaches another device.
 */
async function sessionsToEnd(
  account: string,
  wanted: "all" | "one"
): Promise<"all" | "one" | "none" | "ask"> {
  if (!account) return "one";
  let person: SignedInPerson | null;
  try {
    person = await signedInPerson();
  } catch (error) {
    reportError(error, "auth-session");
    return "one";
  }
  if (!person) return "none";
  return person.id === account ? wanted : "ask";
}

async function endSession({
  account,
  returnTo,
  wanted,
}: {
  account: string;
  returnTo: Route | null;
  wanted: "all" | "one";
}): Promise<never> {
  const sessions = await sessionsToEnd(account, wanted);
  if (sessions === "ask") redirect(whoIsSigningInPath(null));

  const sessionToken = await readSessionCookie();
  let endedAll = false;

  if (sessionToken && sessions !== "none") {
    try {
      if (sessions === "all") {
        await logoutAllSessions(sessionToken);
        endedAll = true;
      } else {
        await logoutSession(sessionToken);
      }
    } catch {
      // Clearing the local cookie still signs the browser out even if the upstream
      // session is already gone.
    }
  }

  await clearSessionCookie();
  // Only a confirmed end of every session may land on the page that says so;
  // otherwise the plain signed-out page tells the truth (this browser only).
  if (returnTo === SIGNED_OUT_ALL_PATH && !endedAll) redirect("/signed-out");
  redirect(returnTo ?? "/");
}

/**
 * Signing out of the Barrels account signs out of every app (ADR-0017). Counts
 * for the account the form was drawn for.
 */
export async function signOutAction(formData: FormData): Promise<never> {
  return await endSession({
    account: readString(formData, "account"),
    returnTo: getSafeReturnTo(readString(formData, "returnTo")),
    wanted: "all",
  });
}

/**
 * "Sign out of Barrels on this phone" (ADR-0086): ends this browser's account
 * session only. Other devices and other sign-ins of the person are untouched.
 */
export async function signOutThisDeviceAction(
  formData: FormData
): Promise<never> {
  // A fixed target, not the form's: only the all-sessions action may land on the
  // page that says every session ended.
  return await endSession({
    account: readString(formData, "account"),
    returnTo: SIGNED_OUT_THIS_DEVICE_PATH,
    wanted: "one",
  });
}

export async function forgotPasswordAction(
  _previousState: ForgotPasswordState,
  formData: FormData
): Promise<ForgotPasswordState> {
  const email = readString(formData, "email");

  if (!email) {
    return { email, error: "Email is required.", success: false };
  }

  try {
    await requestPasswordRecovery(email);
    // The emailed link carries no return address, so keep it in this browser.
    await rememberResetReturn(readString(formData, "returnTo"));
    // Always show success — avoids leaking whether the address is registered.
    return { email, error: null, success: true };
  } catch (error) {
    reportError(error, "auth-forgot-password");
    return {
      email,
      error: isAuthApiError(error)
        ? error.detail
        : "Unable to reach the auth service.",
      success: false,
    };
  }
}

export async function resetPasswordAction(
  _previousState: ResetPasswordState,
  formData: FormData
): Promise<ResetPasswordState> {
  const token = readString(formData, "token");
  const newPassword = readString(formData, "new_password");
  const totpCode = readString(formData, "totp_code");

  if (!token) {
    return {
      error: "Reset token is missing. Request a new link.",
      next: null,
      success: false,
    };
  }

  if (!newPassword) {
    return { error: "New password is required.", next: null, success: false };
  }

  let response: PasswordResetSignInResponse;
  try {
    response = await resetPasswordAndSignIn({ token, newPassword, totpCode });
  } catch (error) {
    reportError(error, "auth-reset-password");
    if (isAuthApiError(error) && error.detail === MFA_REQUIRED_DETAIL) {
      // The first attempt without a code is the prompt, not a failure. Nothing
      // has changed yet and the link still works.
      return {
        error: totpCode
          ? "That code was not accepted. Try the current code from your authenticator."
          : null,
        next: "mfa",
        success: false,
      };
    }
    return {
      error: isAuthApiError(error)
        ? error.detail
        : "Unable to reach the auth service.",
      next: null,
      success: false,
    };
  }

  const session = response.session;
  if (!session) {
    // Saved, but this account has to sign in with an emailed code.
    return { error: null, next: null, success: true };
  }

  try {
    await writeSessionCookie(session.session_token, session.session_expires_at);
  } catch (error) {
    reportError(error, "auth-session");
    return {
      error:
        "Your password was changed, but we could not sign you in. Sign in with your new password.",
      next: null,
      success: false,
    };
  }

  redirect(returnForAccount(await takeResetReturn(), session.user.id) ?? "/");
}
