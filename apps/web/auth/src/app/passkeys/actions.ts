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
import { returnForAccount } from "@/lib/return-for-account";
import { getSafeReturnTo } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
  writeSessionCookie,
} from "@/lib/session";
import {
  askWhenSomeoneIsSignedIn,
  formIsForThisPerson,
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

/** The signed-in person's id and access token, or null when there is no live session. */
async function signedInAccount(): Promise<{
  accessToken: string;
  id: string;
} | null> {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) return null;
  try {
    const { access_token, user } =
      await exchangeSessionForAccessToken(sessionToken);
    return { accessToken: access_token, id: user.id };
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

/** Verify the passkey and open its session; the refusal, or whose session it is. */
async function passkeySession(
  credential: PasskeyAssertion,
  totpCode: string | undefined
): Promise<PasskeySignInResult | { ok: true; account: string }> {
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
    return { ok: true, account: session.user.id };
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
  // Asked again here: the prompt can stay open for a long time.
  if (!(await askOnSignInPage(page))) {
    return { ok: false, error: PASSKEY_SIGN_IN_FAILED };
  }
  const returnTo = getSafeReturnTo(page.returnTo);
  const result = await passkeySession(credential, page.totpCode);
  if (!result.ok) {
    if (await askOnSignInPage(page)) return result;
    redirect(whoIsSigningInPath(returnTo));
  }
  // Same place a code sign-in returns to; validated before it is used.
  redirect(returnForAccount(returnTo, result.account) ?? "/");
}

/** `account` is the id the prompt was drawn for: a passkey is added to no other. */
export async function beginPasskeyRegistration(
  account: string
): Promise<PasskeyStartResult> {
  const signedIn = await signedInAccount();
  if (!signedIn) return { ok: false, reason: "failed" };
  if (signedIn.id !== account) return { ok: false, reason: "other-account" };
  try {
    const { options, ceremony_token } = await passkeyRegisterOptions(
      signedIn.accessToken
    );
    await setCeremonyToken(PASSKEY_REGISTER_COOKIE, ceremony_token);
    return { ok: true, options };
  } catch (error) {
    return startFailure(error);
  }
}

export async function finishPasskeyRegistration(
  credential: PasskeyAttestation,
  account: string
): Promise<PasskeyRegisterResult> {
  // First, and before any cookie changes: a change draws the page again, for
  // whoever is signed in now.
  const signedIn = await signedInAccount();
  if (!signedIn) return { ok: false, error: PASSKEY_SIGN_IN_AGAIN };
  if (signedIn.id !== account) {
    return { ok: false, error: PASSKEY_ADD_FAILED, otherAccount: true };
  }
  const ceremonyToken = await takeCeremonyToken(PASSKEY_REGISTER_COOKIE);
  if (!ceremonyToken || typeof credential !== "object" || !credential) {
    return { ok: false, error: PASSKEY_ADD_FAILED };
  }
  try {
    const registered = await passkeyRegisterVerify(
      signedIn.accessToken,
      ceremonyToken,
      credential
    );
    // Recovery codes come back only with a privileged account's first passkey.
    return { ok: true, recoveryCodes: registered.recovery_codes ?? [] };
  } catch (error) {
    return registerFailure(error);
  }
}

/** "Not now", or done with the recovery codes: remembered for the browser, then on to `returnTo`. Works without script. */
export async function dismissPasskeyPrompt(formData: FormData): Promise<void> {
  const value = formData.get("returnTo");
  const returnTo = getSafeReturnTo(typeof value === "string" ? value : null);
  if (!(await formIsForThisPerson(formData.get("account")))) {
    redirect(whoIsSigningInPath(returnTo));
  }
  await rememberPasskeyOffer();
  redirect(returnTo ?? "/");
}
