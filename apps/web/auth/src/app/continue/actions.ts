"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import {
  continuePath,
  parseHandoffRequest,
  pkceFromQuery,
  startHandoff,
  withoutPrompt,
} from "@/lib/handoff";
import { returnForAccount } from "@/lib/return-for-account";
import {
  clearSessionCookie,
  logoutSession,
  readSessionCookie,
} from "@/lib/session";
import {
  formIsForThisPerson,
  signedInPerson,
  whoIsSigningInPath,
} from "@/lib/signed-in-person";

/** "Join <app>": grant the app's default role, then continue into it. */
export async function joinApp(formData: FormData): Promise<void> {
  const request = parseHandoffRequest(
    String(formData.get("app") ?? ""),
    String(formData.get("state") ?? ""),
    pkceFromQuery((name) => {
      const value = formData.get(name);
      return typeof value === "string" ? value : null;
    })
  );
  if (!request) redirect("/");
  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    redirect(
      `/?app=${request.app}&returnTo=${encodeURIComponent(continuePath(request))}`
    );
  }
  // The request to join counts only for the account the screen was drawn for.
  const account = String(formData.get("account") ?? "");
  if (!(await formIsForThisPerson(account))) {
    redirect(whoIsSigningInPath(continuePath(request)));
  }
  const result = await startHandoff(request, sessionToken, true);
  // Not agreed to the current Terms (#3661): /continue shows the Agree screen first.
  // That page goes on for this account only.
  const back = continuePath(request);
  redirect(
    result.kind === "redirect"
      ? result.url
      : (returnForAccount(back, account) ?? back)
  );
}

/**
 * "Continue as <name>" (#3755): the person confirmed this account for a phone app.
 * Comes back to /continue with that account's id; the hand-off itself still runs
 * there with every check (terms, staff scope, approval). The answer
 * counts for the account it named; for any other, /continue asks again.
 */
export async function continueAsAccount(formData: FormData): Promise<void> {
  const request = parseHandoffRequest(
    String(formData.get("app") ?? ""),
    String(formData.get("state") ?? ""),
    pkceFromQuery((name) => {
      const value = formData.get(name);
      return typeof value === "string" ? value : null;
    })
  );
  if (!request) redirect("/");
  // No session: /continue sends the person to sign in, as it does for any request.
  const person = await signedInPerson().catch(() => null);
  const confirmed = person !== null && person.id === formData.get("account");
  const back = continuePath(withoutPrompt(request));
  redirect(confirmed ? (returnForAccount(back, person.id) ?? back) : back);
}

/**
 * "Sign in again" (`prompt=login`) and "Use another account": signs this browser out,
 * every app included, when its account is the one the screen was drawn for (for
 * another one the screen comes again), then signs in from scratch and returns to /continue without
 * the prompt, so the next code is issued only after a fresh credential. Other devices
 * keep theirs.
 */
export async function signInAgain(formData: FormData): Promise<void> {
  const request = parseHandoffRequest(
    String(formData.get("app") ?? ""),
    String(formData.get("state") ?? ""),
    pkceFromQuery((name) => {
      const value = formData.get(name);
      return typeof value === "string" ? value : null;
    })
  );
  if (!request) redirect("/");
  if (!(await formIsForThisPerson(formData.get("account")))) {
    redirect(continuePath(request));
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
  redirect(
    `/?${new URLSearchParams({ app: request.app, returnTo: continuePath(withoutPrompt(request)) })}` as Route
  );
}
