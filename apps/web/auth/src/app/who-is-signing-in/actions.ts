"use server";

import { redirect } from "next/navigation";
import { getSafeReturnTo } from "@/lib/return-to";
import {
  clearSessionCookie,
  logoutSession,
  readSessionCookie,
} from "@/lib/session";
import { signInPath } from "@/lib/sign-in-links";
import {
  formIsForThisPerson,
  whoIsSigningInPath,
} from "@/lib/signed-in-person";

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
  // Nobody signed in: the sign-in page shows its form.
  if (!(await formIsForThisPerson(formData.get("account")))) {
    redirect(whoIsSigningInPath(returnTo));
  }
  // The sign-in page sends this account on, after the terms check.
  const account = read(formData, "account") ?? undefined;
  redirect(signInPath("/", { account, returnTo }));
}

/**
 * "Use another account": signs this browser out, every app included, then signs in.
 * Ends only the sessions of the account the question named; for another one, the
 * question comes again.
 */
export async function signInAsAnotherPerson(formData: FormData): Promise<void> {
  const returnTo = getSafeReturnTo(read(formData, "returnTo"));
  if (!(await formIsForThisPerson(formData.get("account")))) {
    redirect(whoIsSigningInPath(returnTo));
  }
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
