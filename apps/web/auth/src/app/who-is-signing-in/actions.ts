"use server";

import { redirect } from "next/navigation";
import { getSafeReturnTo } from "@/lib/return-to";
import {
  clearSessionCookie,
  logoutSession,
  readSessionCookie,
} from "@/lib/session";
import { signInPath } from "@/lib/sign-in-links";
import { signedInPerson, whoIsSigningInPath } from "@/lib/signed-in-person";

function read(formData: FormData, key: string): string | null {
  const value = formData.get(key);
  return typeof value === "string" ? value : null;
}

/**
 * "Continue as <name>" on the sign-in page. The answer
 * counts for the account it named; for any other, the question comes again.
 */
export async function continueAsSignedIn(formData: FormData): Promise<void> {
  const returnTo = getSafeReturnTo(read(formData, "returnTo"));
  const person = await signedInPerson().catch(() => undefined);
  // Nobody signed in: the sign-in page shows its form.
  if (person !== null && person?.id !== read(formData, "account")) {
    redirect(whoIsSigningInPath(returnTo));
  }
  // The sign-in page sends a signed-in visitor on, after the terms check.
  redirect(signInPath("/", { returnTo }));
}

/** "Use another account": ends this browser's account session only, then signs in. */
export async function signInAsAnotherPerson(formData: FormData): Promise<void> {
  const returnTo = getSafeReturnTo(read(formData, "returnTo"));
  const sessionToken = await readSessionCookie();
  if (sessionToken) {
    try {
      await logoutSession(sessionToken);
    } catch {
      // The cookie is cleared below either way.
    }
  }
  await clearSessionCookie();
  redirect(signInPath("/", { returnTo }));
}
