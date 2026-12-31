import "server-only";

import type { Route } from "next";
import { INVITED_START } from "@/lib/invited";
import { reportError } from "@/lib/report-error";
import { signInPath } from "@/lib/sign-in-links";
import { listPasskeys, passkeyEligibility } from "./passkey-api";
import { hasPasskeyOffer, rememberPasskeyOffer } from "./passkey-cookies";
import { exchangeSessionForAccessToken, isAuthApiError } from "./session";

/**
 * Where a code sign-in goes next: the one-time upgrade prompt, or `returnTo`.
 *
 * The prompt is offered once per browser (the offer marker is set the moment
 * it is offered, and dismissing it keeps it set for 90 days) and only to an
 * account with no passkey that the API says may register (the pilot). A flag that is off (404), a failed lookup or any
 * other problem means no prompt: sign-in itself must never fail because of
 * the upgrade. Browser support is checked on the prompt page, not here. A
 * sign-in already headed for the prompt (a signed-out visit to it) is not
 * wrapped in a second one.
 */
export async function passkeyUpgradeDestination(
  accessToken: string,
  returnTo: Route | null
): Promise<Route | null> {
  if (returnTo !== null && isPasskeyPromptPath(returnTo)) return null;
  // A new member of staff is asked in their own step 3, beside a password.
  if (returnTo === INVITED_START) return null;
  try {
    if (await hasPasskeyOffer()) return null;
    const passkeys = await listPasskeys(accessToken);
    if (passkeys.length > 0) return null;
    if (!(await passkeyEligibility(accessToken)).can_register) return null;
    await rememberPasskeyOffer();
    return signInPath("/passkeys/new", { returnTo });
  } catch (error) {
    if (!isAuthApiError(error) || error.status >= 500) {
      reportError(error, "auth-passkey-offer");
    }
    return null;
  }
}

const PASSKEY_PROMPT_PATH = "/passkeys/new";
const QUERY_OR_HASH = /[?#]/u;

function isPasskeyPromptPath(returnTo: string): boolean {
  const path = returnTo.split(QUERY_OR_HASH, 1)[0];
  return path === PASSKEY_PROMPT_PATH || path === `${PASSKEY_PROMPT_PATH}/`;
}

/**
 * Whether the signed-in account can be offered a passkey now: the flag is on
 * and the API says this account may register. A flag that is off (404), an
 * expired session or any other problem means no.
 */
export async function passkeyAvailableForSession(
  sessionToken: string
): Promise<boolean> {
  try {
    const { access_token } = await exchangeSessionForAccessToken(sessionToken);
    return (await passkeyEligibility(access_token)).can_register;
  } catch (error) {
    if (!isAuthApiError(error) || error.status >= 500) {
      reportError(error, "auth-passkey-offer");
    }
    return false;
  }
}
