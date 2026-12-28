"use server";

import {
  authGetAccountSecurity,
  authReplaceRecoveryCodes,
  authRevokeSecuritySession,
  authTwofaActivate,
  authTwofaDisable,
  authTwofaSendCode,
  authTwofaSetup,
  authUpdatePasswordMe,
  createClient,
  messageSchema,
  userPublicSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth-config";
import {
  ACCOUNT_FIELD,
  accountRefusal,
  PageAccountError,
} from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import type { EmailChangeState, GuardedResult } from "@/lib/security-types";

const API_PREFIX = /\/api\/v1(?=\/|$)/u;
// The API answers 429 when a limit on these routes is reached: a one-minute window, or
// the account lockout after repeated wrong codes or passwords (#1533), which lasts longer.
const TOO_MANY_ATTEMPTS =
  "Too many attempts. Wait a few minutes and try again.";
const SIGN_IN_TO_MANAGE = "Sign in to manage account security";
const EMAIL_PROOF_PREFIX = "email_change_proof_required: ";
const RECENT_SIGN_IN_REQUIRED = "recent_sign_in_required";
const CONFIRM_FIRST = "For your safety, confirm it's you before changing this.";
const CHANGE_FAILED = "That did not work. Try again in a moment.";
/** Where an email change lands: this device stays signed in (#3083). */
const EMAIL_CHANGED_PATH = "/security?notice=email-changed";

/** The API wants a fresh "Confirm it's you" (403 `recent_sign_in_required`). */
class ConfirmRequiredError extends Error {}

const messageParser = {
  parse: (payload: unknown) => messageSchema.parse(payload),
};
const userParser = {
  parse: (payload: unknown) => userPublicSchema.parse(payload),
};

/**
 * The app token, only when it belongs to the account the page was opened for: another
 * person may have signed in on this browser since. The check is on the very exchange
 * that the token comes from.
 */
async function accessTokenFor(
  sessionToken: string,
  account: unknown,
  outcome?: string
): Promise<string> {
  const { access_token: accessToken, user } =
    await exchangeSessionForAccessToken(getAuthConfig(), sessionToken);
  const refusal = accountRefusal(account, user.id, outcome);
  if (refusal) throw new PageAccountError(refusal);
  return accessToken;
}

async function accessTokenFromCookieFor(
  account: unknown,
  outcome?: string
): Promise<string> {
  const token = await readSessionCookie(getAuthConfig());
  if (!token) throw new Error(SIGN_IN_TO_MANAGE);
  return await accessTokenFor(token, account, outcome);
}

/** The refusal of `accessTokenFor` as a value: the API was not asked for the change. */
function notThisAccount(error: PageAccountError) {
  return {
    status: "error",
    message: error.message,
    unchanged: true,
  } as const;
}

/**
 * An isolated API client per call keeps one person's bearer token out of
 * shared server state. 429 says to wait; anything else gets one generic sentence.
 */
function securityClient(accessToken: string) {
  const config = getAuthConfig();
  const client = createClient({
    baseURL: config.authApiBaseUrl,
    headers: { Authorization: `Bearer ${accessToken}` },
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, config.authApiPrefix),
    signal: AbortSignal.timeout(10_000),
  }));
  client.interceptors.error.use((error) => {
    // A failed call is a ResponseError (status, data); a network error or an
    // abort has neither and falls through to the generic sentence.
    const { status, data } = error as { status?: number; data?: unknown };
    if (
      status === 403 &&
      typeof data === "object" &&
      data !== null &&
      "code" in data &&
      data.code === RECENT_SIGN_IN_REQUIRED
    ) {
      throw new ConfirmRequiredError(CONFIRM_FIRST);
    }
    if (status === 429) {
      throw new Error(TOO_MANY_ATTEMPTS);
    }
    throw new Error(
      "Unable to update security settings. Check your code and try again."
    );
  });
  return client;
}

/**
 * Run a change that needs a fresh confirmation. A refusal for an old sign-in comes
 * back as `confirm`, and any other failure as one sentence (the rate-limit one
 * passes through); nothing here carries a value the person typed.
 */
async function guarded<T>(
  area: string,
  task: () => Promise<T>
): Promise<GuardedResult<T>> {
  try {
    return { status: "ok", value: await task() };
  } catch (error) {
    if (error instanceof ConfirmRequiredError) {
      return { status: "confirm", message: CONFIRM_FIRST };
    }
    if (error instanceof PageAccountError) return notThisAccount(error);
    reportError(error, area);
    return {
      status: "error",
      message:
        error instanceof Error && error.message === TOO_MANY_ATTEMPTS
          ? TOO_MANY_ATTEMPTS
          : CHANGE_FAILED,
    };
  }
}

/**
 * Security details, read on the server with the current session. A page that is open
 * already names its `account`: it then gets nobody else's.
 */
export async function loadSecurity(account?: string) {
  const config = getAuthConfig();
  const token = await readSessionCookie(config);
  if (!token) throw new Error(SIGN_IN_TO_MANAGE);
  const currentSession = await exchangeSessionForAccessToken(config, token);
  const refusal =
    account === undefined
      ? null
      : accountRefusal(account, currentSession.user.id);
  if (refusal) throw new PageAccountError(refusal);
  const security = await authGetAccountSecurity({
    client: securityClient(currentSession.access_token),
  }).unwrap();
  return {
    ...security,
    current_session_mfa_verified: Boolean(
      currentSession.session.mfa_verified_at
    ),
  };
}

export async function beginMfa(account: string) {
  return await guarded("account-security-two-step-setup", async () =>
    authTwofaSetup({
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap()
  );
}

/** Turn two-step on. A wrong code throws; a page of another account gets a sentence. */
export async function activateMfa(
  code: string,
  emailCode: string | undefined,
  account: string
): Promise<GuardedResult<{ recovery_codes: string[] }>> {
  try {
    const value = await authTwofaActivate({
      body: { code, email_code: emailCode },
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap();
    return { status: "ok", value };
  } catch (error) {
    if (error instanceof PageAccountError) return notThisAccount(error);
    throw error;
  }
}

/**
 * Change the password after "Confirm it's you" (#3083). This device stays signed in
 * and every other session ends, so the cookie is kept. `account`, here and below, is
 * the one the page was opened for: nobody else's account is changed.
 */
export async function changeAccountPassword(
  newPassword: string,
  account: string
) {
  return await guarded("account-security-password", async () =>
    authUpdatePasswordMe({
      body: { new_password: newPassword },
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap()
  );
}

/** What adding a first password came to. `needs_code` means the session's proof ran
 * out: show the emailed-code field. */
export type AddPasswordResult =
  | { status: "added" }
  | { status: "needs_code" }
  | { status: "error"; error: string };

const PASSWORD_PROOF_REQUIRED = "password_proof_required";

/** Email a 6-digit code to the account address, for a session whose proof is old. */
export async function sendAddPasswordCodeAction(
  account: string
): Promise<EmailChangeState> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) redirect("/signin");
  try {
    const accessToken = await accessTokenFor(
      sessionToken,
      account,
      "No code was sent"
    );
    await authApiFetch(config, "/auth/users/me/password/code", messageParser, {
      accessToken,
      method: "POST",
    });
  } catch (error) {
    if (error instanceof PageAccountError) {
      return { error: error.message, codeSent: false };
    }
    reportError(error, "account-security-password-code");
    return {
      error: isAuthApiError(error)
        ? error.detail
        : "Unable to send a code. Try again.",
      codeSent: false,
    };
  }
  return { error: null, codeSent: true };
}

/** Add the first password to an email-code account. No current password; the API
 * wants fresh proof of the mailbox or `emailCode`. This session stays signed in. */
export async function addAccountPassword(
  newPassword: string,
  emailCode: string | undefined,
  account: string
): Promise<AddPasswordResult> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) redirect("/signin");
  const body: Record<string, string> = { new_password: newPassword };
  if (emailCode) body.email_code = emailCode;
  try {
    const accessToken = await accessTokenFor(sessionToken, account);
    await authApiFetch(config, "/auth/users/me/password", messageParser, {
      accessToken,
      body,
      method: "POST",
    });
  } catch (error) {
    if (isAuthApiError(error) && error.code === PASSWORD_PROOF_REQUIRED) {
      return { status: "needs_code" };
    }
    if (error instanceof PageAccountError) {
      return { status: "error", error: error.message };
    }
    reportError(error, "account-security-add-password");
    if (isAuthApiError(error) && error.status === 429) {
      return { status: "error", error: TOO_MANY_ATTEMPTS };
    }
    return {
      status: "error",
      error:
        isAuthApiError(error) && error.status < 500
          ? error.detail
          : "Unable to add your password. Try again.",
    };
  }
  return { status: "added" };
}

/** New recovery codes, after "Confirm it's you" (#3083). */
export async function replaceRecoveryCodes(account: string) {
  return await guarded("account-security-recovery-codes", async () =>
    authReplaceRecoveryCodes({
      body: {},
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap()
  );
}

/** Turn two-step off, after "Confirm it's you" (#3083). */
export async function disableMfa(account: string) {
  return await guarded("account-security-two-step-off", async () =>
    authTwofaDisable({
      body: {},
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap()
  );
}

const LOST_APP_REFUSED =
  "That was not accepted. Check your password or emailed code and your recovery code, then try again.";

/**
 * Turn two-step off with a recovery code, for someone who lost the authenticator
 * ("Confirm it's you" cannot take a recovery code). The body proof stands in for the
 * confirmation: the password, or an emailed code for an account with none, plus the
 * recovery code (#3083, #1533). Nothing typed is kept in an error.
 */
export async function disableMfaWithRecoveryCode(
  proof: {
    emailCode?: string;
    password?: string;
    recoveryCode: string;
  },
  account: string
): Promise<GuardedResult<{ enabled: boolean }>> {
  try {
    const value = await authTwofaDisable({
      body: {
        code: proof.recoveryCode,
        password: proof.password || undefined,
        email_code: proof.emailCode || undefined,
      },
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap();
    return { status: "ok", value };
  } catch (error) {
    if (error instanceof PageAccountError) return notThisAccount(error);
    reportError(error, "account-security-two-step-off-recovery");
    return {
      status: "error",
      message:
        error instanceof Error && error.message === TOO_MANY_ATTEMPTS
          ? TOO_MANY_ATTEMPTS
          : LOST_APP_REFUSED,
    };
  }
}

/** Email a code to the account address, the proof for turning two-step off with no password. */
export async function sendDisableCodeAction(
  account: string
): Promise<EmailChangeState> {
  try {
    await authTwofaSendCode({
      client: securityClient(
        await accessTokenFromCookieFor(account, "No code was sent")
      ),
    }).unwrap();
  } catch (error) {
    if (error instanceof PageAccountError) {
      return { error: error.message, codeSent: false };
    }
    reportError(error, "account-security-two-step-off-code");
    return {
      error:
        error instanceof Error && error.message === TOO_MANY_ATTEMPTS
          ? TOO_MANY_ATTEMPTS
          : "Unable to send a code. Try again.",
      codeSent: false,
    };
  }
  return { error: null, codeSent: true };
}

/** Sign one session out. A failed call throws; a page of another account gets a sentence. */
export async function revokeSecuritySession(id: string, account: string) {
  try {
    await authRevokeSecuritySession({
      path: { session_id: id },
      client: securityClient(await accessTokenFromCookieFor(account)),
    }).unwrap();
    return { status: "ok" } as const;
  } catch (error) {
    if (error instanceof PageAccountError) return notThisAccount(error);
    throw error;
  }
}

/** The sentence for a refused email change. The API's wording is kept for a 4xx. */
function describeEmailChangeError(error: unknown): string {
  if (isAuthApiError(error) && error.status === 429) return TOO_MANY_ATTEMPTS;
  if (isAuthApiError(error) && error.status < 500) {
    return error.detail.startsWith(EMAIL_PROOF_PREFIX)
      ? error.detail.slice(EMAIL_PROOF_PREFIX.length)
      : error.detail;
  }
  return "Unable to change your email. Try again.";
}

/**
 * Change the sign-in email in two steps after "Confirm it's you" (#3083). With no
 * `email_code` this asks the API to send a code to the NEW address; with one it sends
 * the change, and only then does the address switch. This device stays signed in and
 * every other one ends; the old address is emailed a notice. An old sign-in comes back
 * as `confirm`, and the page asks inline and sends the same form again.
 */
export async function changeEmailAction(
  _previousState: EmailChangeState,
  formData: FormData
): Promise<EmailChangeState> {
  const email = readString(formData, "email");
  const emailCode = readString(formData, "email_code");
  if (!email) {
    return { error: "Enter your new email address.", codeSent: false };
  }
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) redirect("/signin");
  try {
    const accessToken = await accessTokenFor(
      sessionToken,
      formData.get(ACCOUNT_FIELD)
    );
    if (!emailCode) {
      await authApiFetch(
        config,
        "/auth/users/me/email-change/code",
        messageParser,
        { accessToken, body: { email }, method: "POST" }
      );
      return { error: null, codeSent: true, confirm: null };
    }
    await authApiFetch(config, "/auth/users/me", userParser, {
      accessToken,
      body: { email, email_code: emailCode },
      method: "PATCH",
    });
  } catch (error) {
    if (
      isAuthApiError(error) &&
      error.status === 403 &&
      error.code === RECENT_SIGN_IN_REQUIRED
    ) {
      return {
        error: null,
        codeSent: Boolean(emailCode),
        confirm: CONFIRM_FIRST,
      };
    }
    if (error instanceof PageAccountError) {
      return { error: error.message, codeSent: Boolean(emailCode) };
    }
    reportError(error, "account-security-email-change");
    return {
      error: describeEmailChangeError(error),
      codeSent: Boolean(emailCode),
    };
  }
  // A redirect, not a re-render: the page tells the person what changed.
  redirect(EMAIL_CHANGED_PATH);
}

function readString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}
