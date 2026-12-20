// The organiser's sign-in (ADR-0086): the PKCE round trip to auth.barrels.gd, then
// one redeem. The emailed code and the authenticator code are asked for at
// auth.barrels.gd, never here.

import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/organiser/errors";
import { failed } from "@/organiser/errors";
import { ORGANISER_PATH } from "@/organiser/routing";
import type { OrganiserSession } from "@/organiser/session";
import { parseLogin } from "@/organiser/session";

/** The app's key in the registry (`AppDefinition.key`; the retired name is `printix`). */
export const ORGANISER_APP = "ticketing";

const REQUEST_TIMEOUT_MS = 15_000;

/** What the return from auth.barrels.gd gave back, checked by `readCallback`. */
export interface SignInReturn {
  readonly code: string;
  readonly state: string;
  readonly verifier: string;
}

/** The return address: the organiser page, which the registry lists exactly. */
export function returnAddress(): string {
  return `${window.location.origin}${ORGANISER_PATH}`;
}

/** auth.barrels.gd's "you signed out" page for this app. */
export function signedOutAddress(authUrl: string): string {
  const url = new URL("/signed-out", authUrl);
  url.searchParams.set("app", ORGANISER_APP);
  url.searchParams.set("device", "1");
  return url.toString();
}

/**
 * Swaps the one-use code and the PKCE verifier for the organiser session and
 * stores it on `session`. Called only after the address was cleaned.
 */
export async function redeemSignIn(
  session: OrganiserSession,
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<true>> {
  try {
    const login = await redeemCode({
      apiUrl: `${origin}/api/v1`,
      code: result.code,
      config: { app: ORGANISER_APP, authUrl, redirectUri: returnAddress() },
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
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "organiser-sign-in");
  }
}
