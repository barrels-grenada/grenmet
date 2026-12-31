import "server-only";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { reportError } from "./report-error";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "./session";
import { signInPath } from "./sign-in-links";

/** The session has ended (401), or the cookie does not hold one (422). */
const NO_SESSION = new Set([401, 422]);

export interface SignedInPerson {
  email: string;
  id: string;
  /** The name to show; the email when the account has none. */
  name: string;
}

/**
 * Who this browser's account session belongs to; null when there is none or it
 * has ended. Throws when the auth service can't say.
 */
export async function signedInPerson(): Promise<SignedInPerson | null> {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) return null;
  try {
    const { user } = await exchangeSessionForAccessToken(sessionToken);
    return {
      email: user.email,
      id: user.id,
      name: user.full_name.trim() || user.email,
    };
  } catch (error) {
    if (isAuthApiError(error) && NO_SESSION.has(error.status)) return null;
    throw error;
  }
}

/**
 * Whether a form drawn for `account` may act now. False when another account is
 * signed in, or when the auth service can't say. Nobody signed in is true: the
 * next page then asks the visitor to sign in.
 */
export async function formIsForThisPerson(
  account: FormDataEntryValue | null
): Promise<boolean> {
  const person = await signedInPerson().catch(() => undefined);
  return person === null || (person !== undefined && person.id === account);
}

/** The sign-in page asking "Continue as <name>" instead of going on by itself. */
export function whoIsSigningInPath(returnTo: string | null): Route {
  return signInPath("/", { ask: true, returnTo });
}

/**
 * For the sign-in actions of the front page, which itself sends a signed-in
 * visitor on; called right before a code is sent or anything is verified. When a
 * session already exists, the same address goes on without a
 * question; any other address, or none (a passkey), is asked who is signing in.
 * Returns true when nobody is signed in, and false when the auth service can't
 * say: the caller then stops, before it changes anything.
 */
export async function askWhenSomeoneIsSignedIn({
  email,
  returnTo,
}: {
  email?: string;
  returnTo: string | null;
}): Promise<boolean> {
  let person: SignedInPerson | null;
  try {
    person = await signedInPerson();
  } catch (error) {
    reportError(error, "auth-session");
    return false;
  }
  if (!person) return true;
  if (email && email.toLowerCase() === person.email.trim().toLowerCase()) {
    redirect(signInPath("/", { account: person.id, returnTo }));
  }
  redirect(whoIsSigningInPath(returnTo));
}
