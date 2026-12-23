// The sign-in redeem (ADR-0086) and the resumed session. Bus signs in at
// auth.barrels.gd as a public client, like Janitor.

import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed } from "@/lib/problems";
import type { BusSession, Person } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's key in the registry (`AppDefinition.key`). */
export const BUS_APP = "bus";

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

/** auth.barrels.gd's "you signed out" page for a phone app (`device=1`). */
export function signedOutAddress(authUrl: string): string {
  const url = new URL("/signed-out", authUrl);
  url.searchParams.set("app", BUS_APP);
  url.searchParams.set("device", "1");
  return url.toString();
}

/** Swaps the one-use code for the app's session. Called after the address was cleaned. */
export async function redeemSignIn(
  session: BusSession,
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<Person>> {
  try {
    const login = await redeemCode({
      apiUrl: `${origin}/api/v1`,
      code: result.code,
      config: { app: BUS_APP, authUrl, redirectUri: returnAddress() },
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
    session.adopt(login);
    return signedIn(session);
  } catch (error) {
    return failed(error, "bus-sign-in");
  }
}

/** After a reload: renews the stored session and says who is signed in. */
export async function resumeSession(
  session: BusSession
): Promise<Outcome<Person>> {
  try {
    await session.ensureFresh();
    return signedIn(session);
  } catch (error) {
    return failed(error, "bus-resume");
  }
}

function signedIn(session: BusSession): Outcome<Person> {
  const person = session.person();
  return person
    ? { ok: true, value: person }
    : { ok: false, problem: { kind: "session-ended" } };
}
