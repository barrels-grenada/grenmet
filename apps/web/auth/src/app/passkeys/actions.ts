"use server";

import { redirect } from "next/navigation";
import {
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  passkeySignInOptions,
  passkeySignInVerify,
} from "@/lib/passkey-api";
import {
  PASSKEY_REGISTER_COOKIE,
  PASSKEY_SIGN_IN_COOKIE,
  rememberPasskeyOffer,
  setCeremonyToken,
  takeCeremonyToken,
} from "@/lib/passkey-cookies";
import type {
  PasskeyAssertion,
  PasskeyAttestation,
  PasskeyRegisterResult,
  PasskeySignInResult,
  PasskeyStartResult,
} from "@/lib/passkey-types";
import {
  PASSKEY_ADD_FAILED,
  PASSKEY_CODE_NEEDED,
  PASSKEY_SIGN_IN_AGAIN,
  PASSKEY_SIGN_IN_FAILED,
  PASSKEY_TOO_MANY_TRIES,
  PASSKEY_UNAVAILABLE,
} from "@/lib/passkey-types";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
  writeSessionCookie,
} from "@/lib/session";
import {
  askWhenSomeoneIsSignedIn,
  whoIsSigningInPath,
} from "@/lib/signed-in-person";

/*
 * Server actions behind the passkey screens. The browser runs the ceremony
 * (navigator.credentials); these actions keep the ceremony token in an
 * httpOnly cookie, so scripts never hold it, and they clear it after use.
 */

/** `code` of the API's 400 when a passkey sign-in also needs an authenticator code. */
const TOTP_CODE_REQUIRED = "totp_code_required";

/** A passkey failure that is the person's own (a refusal), not a fault of ours. */
function isRefusal(error: unknown): boolean {
  return isAuthApiError(error) && error.status < 500;
}

function startFailure(error: unknown): PasskeyStartResult {
  if (isAuthApiError(error) && error.status === 404) {
    return { ok: false, reason: "unavailable" };
  }
  if (!isRefusal(error)) reportError(error, "auth-passkey");
  return { ok: false, reason: "failed" };
}

function registerFailure(error: unknown): PasskeyRegisterResult {
  if (isAuthApiError(error)) {
    if (error.status === 404) return { ok: false, error: PASSKEY_UNAVAILABLE };
    if (error.status === 401 || error.status === 403) {
      return { ok: false, error: PASSKEY_SIGN_IN_AGAIN };
    }
    if (error.status === 429)
      return { ok: false, error: PASSKEY_TOO_MANY_TRIES };
  }
  if (!isRefusal(error)) reportError(error, "auth-passkey");
  return { ok: false, error: PASSKEY_ADD_FAILED };
}

/** The signed-in person's access token, or null when there is no live session. */
async function accessTokenOrNull(): Promise<string | null> {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) return null;
  try {
    const { access_token } = await exchangeSessionForAccessToken(sessionToken);
    return access_token;
  } catch (error) {
    if (!isRefusal(error)) reportError(error, "auth-passkey");
    return null;
  }
}

interface PasskeySignInPage {
  /** Ask who is signing in when a session already exists. */
  askWhenSignedIn: boolean;
  returnTo: string | null;
}

/** False when the auth service can't say who is signed in. */
async function askOnSignInPage(page: PasskeySignInPage): Promise<boolean> {
  if (!page.askWhenSignedIn) return true;
  return await askWhenSomeoneIsSignedIn({
    returnTo: getSafeReturnTo(page.returnTo),
  });
}

export async function beginPasskeySignIn(
  page: PasskeySignInPage
): Promise<PasskeyStartResult> {
  if (!(await askOnSignInPage(page))) return { ok: false, reason: "failed" };
  try {
    const { options, ceremony_token } = await passkeySignInOptions();
    await setCeremonyToken(PASSKEY_SIGN_IN_COOKIE, ceremony_token);
    return { ok: true, options };
  } catch (error) {
    return startFailure(error);
  }
}

/** Verify the passkey and open its session; the refusal, or null when it worked. */
async function passkeySession(
  credential: PasskeyAssertion,
  totpCode: string | undefined
): Promise<PasskeySignInResult | null> {
  const ceremonyToken = await takeCeremonyToken(PASSKEY_SIGN_IN_COOKIE);
  if (!ceremonyToken || typeof credential !== "object" || !credential) {
    return { ok: false, error: PASSKEY_SIGN_IN_FAILED };
  }
  try {
    const session = await passkeySignInVerify(
      ceremonyToken,
      credential,
      typeof totpCode === "string" && totpCode.trim()
        ? totpCode.trim()
        : undefined
    );
    await writeSessionCookie(session.session_token, session.session_expires_at);
    return null;
  } catch (error) {
    // The passkey was good but the account also needs a code (the API spent the
    // ceremony): ask for it, and the next try starts a fresh ceremony.
    if (isAuthApiError(error) && error.code === TOTP_CODE_REQUIRED) {
      return { ok: false, error: PASSKEY_CODE_NEEDED, needsCode: true };
    }
    if (!isRefusal(error)) reportError(error, "auth-passkey");
    return { ok: false, error: PASSKEY_SIGN_IN_FAILED };
  }
}

export async function finishPasskeySignIn(
  credential: PasskeyAssertion,
  page: PasskeySignInPage & { totpCode?: string }
): Promise<PasskeySignInResult> {
  const refusal = await passkeySession(credential, page.totpCode);
  if (refusal) {
    if (await askOnSignInPage(page)) return refusal;
    redirect(whoIsSigningInPath(getSafeReturnTo(page.returnTo)));
  }
  // Same place a code sign-in returns to; validated before it is used.
  redirect(getSafeReturnTo(page.returnTo) ?? "/");
}

export async function beginPasskeyRegistration(): Promise<PasskeyStartResult> {
  const accessToken = await accessTokenOrNull();
  if (!accessToken) return { ok: false, reason: "failed" };
  try {
    const { options, ceremony_token } =
      await passkeyRegisterOptions(accessToken);
    await setCeremonyToken(PASSKEY_REGISTER_COOKIE, ceremony_token);
    return { ok: true, options };
  } catch (error) {
    return startFailure(error);
  }
}

export async function finishPasskeyRegistration(
  credential: PasskeyAttestation
): Promise<PasskeyRegisterResult> {
  const ceremonyToken = await takeCeremonyToken(PASSKEY_REGISTER_COOKIE);
  if (!ceremonyToken || typeof credential !== "object" || !credential) {
    return { ok: false, error: PASSKEY_ADD_FAILED };
  }
  const accessToken = await accessTokenOrNull();
  if (!accessToken) return { ok: false, error: PASSKEY_SIGN_IN_AGAIN };
  try {
    const registered = await passkeyRegisterVerify(
      accessToken,
      ceremonyToken,
      credential
    );
    // Recovery codes come back only with a privileged account's first passkey.
    return { ok: true, recoveryCodes: registered.recovery_codes ?? [] };
  } catch (error) {
    return registerFailure(error);
  }
}

/** "Not now": remembered for the browser, then on to `returnTo`. Works without script. */
export async function dismissPasskeyPrompt(formData: FormData): Promise<void> {
  const value = formData.get("returnTo");
  await rememberPasskeyOffer();
  redirect(getSafeReturnTo(typeof value === "string" ? value : null) ?? "/");
}
