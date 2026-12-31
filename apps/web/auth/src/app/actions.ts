"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { ASK_WHEN_SIGNED_IN } from "@/components/ask-when-signed-in";
import { isAccountClosed } from "@/lib/closed-account";
import { reportError } from "@/lib/report-error";
import { rememberResetReturn, takeResetReturn } from "@/lib/reset-return";
import { returnForAccount } from "@/lib/return-for-account";
import { getRequestedAppName, getSafeReturnTo } from "@/lib/return-to";
import type { SessionLoginResponse } from "@/lib/session";
import {
  clearSessionCookie,
  createSession,
  endedOnThisDevice,
  isAuthApiError,
  logoutAllSessions,
  readSessionCookie,
  requestPasswordRecovery,
  resetPassword,
  writeSessionCookie,
} from "@/lib/session";
import { markOfSession, SESSION_MARK_FIELD } from "@/lib/session-mark";
import {
  SIGN_OUT_NOT_ENDED_PATH,
  signOutEverywhereNotEndedPath,
} from "@/lib/sign-in-links";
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
  if (isAccountClosed(error)) {
    return {
      closed: true,
      error: "This account is closed. You can still bring it back.",
      email,
      next: null,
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
    // A closed account is an answer for its owner, not a fault.
    if (!isAccountClosed(error)) reportError(error, "auth-sign-in");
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

/** Where "Sign out" lands: its own page, never `all=1`. */
const SIGNED_OUT_THIS_DEVICE_PATH = "/signed-out?done=phone" as Route;
const SIGNED_OUT_ALL_PATH = "/signed-out?all=1";

/**
 * Which sessions a sign-out form may end, by the account it was drawn for:
 * - that account is still signed in: what the button says;
 * - another account is signed in now: none, and the person is asked who is
 *   signing in;
 * - nobody is: this browser's session. It can be past its hour without activity, and
 *   is then kept for an unlock until it is ended here (ADR-0086);
 * - the form names no account: this browser's session only, so it never reaches
 *   another device;
 * - unknown (an outage): the same for "Sign out". For "Sign out everywhere" none yet:
 *   the person tries again, and does not take the smaller sign-out for the one they
 *   asked for.
 *
 * Whenever nobody confirms whose session it is, it must be the session the form was
 * drawn for. Another one can belong to somebody who signed in since: none ends, and
 * the person is asked. A form without a mark is of a page from before the update.
 */
async function sessionsToEnd({
  account,
  drawnFor,
  sessionToken,
  wanted,
}: {
  account: string;
  drawnFor: string;
  sessionToken: string;
  wanted: "all" | "one";
}): Promise<"all" | "one" | "ask" | "unknown"> {
  const isAnother = drawnFor !== "" && drawnFor !== markOfSession(sessionToken);
  const thisBrowser = isAnother ? "ask" : "one";
  if (!account) return thisBrowser;
  let person: SignedInPerson | null;
  try {
    person = await signedInPerson();
  } catch (error) {
    reportError(error, "auth-session");
    // 403: the API answered, and refuses this account. There is nothing to wait for.
    const refused = isAuthApiError(error) && error.status === 403;
    return wanted === "one" || refused || isAnother ? thisBrowser : "unknown";
  }
  if (!person) return thisBrowser;
  return person.id === account ? wanted : "ask";
}

async function endSession({
  account,
  drawnFor,
  returnTo,
  wanted,
}: {
  account: string;
  /** The mark of the session that the form was drawn for; empty when it has none. */
  drawnFor: string;
  returnTo: Route | null;
  wanted: "all" | "one";
}): Promise<never> {
  const sessionToken = await readSessionCookie();
  let sessions: Awaited<ReturnType<typeof sessionsToEnd>> = "one";
  let ended = false;

  if (sessionToken) {
    sessions = await sessionsToEnd({ account, drawnFor, sessionToken, wanted });
    if (sessions === "ask") redirect(whoIsSigningInPath(null));
    if (sessions === "all") {
      ended = await logoutAllSessions(sessionToken).then(
        () => true,
        () => false
      );
    } else if (sessions === "one") {
      ended = await endedOnThisDevice(sessionToken);
    }
    // Nobody confirmed the end, so the apps opened with this sign-in may still be open.
    // The cookie stays: without it the person could not try again.
    if (!ended) {
      redirect(
        wanted === "all" && account
          ? signOutEverywhereNotEndedPath(account)
          : SIGN_OUT_NOT_ENDED_PATH
      );
    }
  }

  await clearSessionCookie();
  // Only a confirmed end of every session may land on the page that says so;
  // otherwise the plain signed-out page tells the truth (this browser only).
  if (returnTo === SIGNED_OUT_ALL_PATH && !(ended && sessions === "all")) {
    redirect("/signed-out");
  }
  redirect(returnTo ?? "/");
}

/**
 * "Sign out everywhere": every session on every device (ADR-0017). Counts for the
 * account the form was drawn for.
 */
export async function signOutAction(formData: FormData): Promise<never> {
  return await endSession({
    account: readString(formData, "account"),
    drawnFor: readString(formData, SESSION_MARK_FIELD),
    returnTo: getSafeReturnTo(readString(formData, "returnTo")),
    wanted: "all",
  });
}

/**
 * "Sign out" (ADR-0086): ends this browser's account session and every app the person
 * opened here. Their other devices are untouched.
 */
export async function signOutThisDeviceAction(
  formData: FormData
): Promise<never> {
  // A fixed target, not the form's: only the all-sessions action may land on the
  // page that says every session ended.
  return await endSession({
    account: readString(formData, "account"),
    drawnFor: readString(formData, SESSION_MARK_FIELD),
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

/** The person signs in next, with the new password: the link alone opens nothing. */
export async function resetPasswordAction(
  _previousState: ResetPasswordState,
  formData: FormData
): Promise<ResetPasswordState> {
  const token = readString(formData, "token");
  const newPassword = readString(formData, "new_password");

  if (!token) {
    return { error: "Reset token is missing. Request a new link." };
  }

  if (!newPassword) {
    return { error: "New password is required." };
  }

  let saved: Awaited<ReturnType<typeof resetPassword>>;
  try {
    saved = await resetPassword({ token, newPassword });
  } catch (error) {
    reportError(error, "auth-reset-password");
    return {
      error: isAuthApiError(error)
        ? error.detail
        : "Unable to reach the auth service.",
    };
  }
  return {
    done: {
      email: saved.email ?? "",
      passwordReady: saved.password_ready ?? null,
      returnTo: await takeResetReturn(),
    },
    error: null,
  };
}
