// The Janitor calls: the sign-in redeem (ADR-0086) and the resumed session. Every
// answer must match the generated schema before a screen shows it.
//
// The cleaner's shift list (`GET /janitorial/me/shift-assignments`) is not in the
// API yet; it arrives with issue #2892, and Today calls nothing until then.

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed } from "@/lib/problems";
import type { JanitorSession, Person } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's key in the registry (`AppDefinition.key`). */
export const JANITOR_APP = "janitor";

const REQUEST_TIMEOUT_MS = 15_000;

/** What the return from auth.barrels.gd gave back, checked by `readCallback`. */
export interface SignInReturn {
  readonly code: string;
  readonly state: string;
  readonly verifier: string;
}

/** The app's return address: its own page, which the registry lists exactly. */
export function returnAddress(): string {
  return `${window.location.origin}/`;
}

/**
 * Swaps the one-use code and the PKCE verifier for the app's session (ADR-0086)
 * and hands it back: the caller decides when it replaces what the phone holds
 * (`take-over.ts`). Called only after the address was cleaned.
 */
export async function redeemSignIn(
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<SessionLoginResponse>> {
  try {
    const login = await redeemCode({
      apiUrl: `${origin}/api/v1`,
      code: result.code,
      config: { app: JANITOR_APP, authUrl, redirectUri: returnAddress() },
      fetcher: (url, init) =>
        fetch(
          new Request(url, {
            ...init,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          })
        ),
      parse: parseLogin,
      state: result.state,
      verifier: result.verifier,
    });
    return { ok: true, value: login };
  } catch (error) {
    return failed(error, "janitor-sign-in");
  }
}

/** After a reload: renews the stored session and says who is signed in. */
export async function resumeSession(
  session: JanitorSession
): Promise<Outcome<Person>> {
  try {
    await session.ensureFresh();
    return signedInPerson(session);
  } catch (error) {
    return failed(error, "janitor-resume");
  }
}

function signedInPerson(session: JanitorSession): Outcome<Person> {
  const person = session.person();
  return person
    ? { ok: true, value: person }
    : { ok: false, problem: { kind: "session-ended" } };
}
