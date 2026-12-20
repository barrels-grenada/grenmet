import type { Browser, BrowserContext } from "@playwright/test";
import {
  accountPool,
  declinedConsent,
  processEnv,
  sessionStorageState,
  signInViaApi,
} from "../../kit";
import { isLoopbackApi } from "../../kit/accounts";
import { isJourneyStack } from "../../kit/journey-stack";

// Shared by the Operations Center journeys (helper, not a spec). The seeded first
// superuser, made an owner of the GAA organisation by scripts/seed_e2e_ops.py,
// signs in through the API and the session is set as the app's own host-only
// cookie (OPS_SESSION_COOKIE_NAME default in src/lib/env.ts). Runs only on the
// browser-journeys stack; elsewhere it returns null and the journey skips.

export const OPS_ORIGIN = "http://localhost:3044";
export const ORGANISATION_SLUG = "gaa";
const SESSION_COOKIE = "ops_session";
const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";

/** A signed-in context for the journey account, or null off the journey stack. */
export async function opsContext(
  browser: Browser
): Promise<BrowserContext | null> {
  // The stack check comes first: an API that is down or is not the journeys
  // stack skips the journey here, before the local-database guard applies.
  if (!(await isJourneyStack(API_URL))) {
    return null;
  }
  if (!isLoopbackApi(API_URL)) {
    throw new Error("The ops journey account exists only in a local database.");
  }
  const [account] = accountPool(processEnv);
  if (!account) {
    throw new Error("No e2e account is configured.");
  }
  const session = await signInViaApi(API_URL, account);
  return browser.newContext({
    baseURL: OPS_ORIGIN,
    storageState: sessionStorageState({
      cookieName: SESSION_COOKIE,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      origin: OPS_ORIGIN,
      origins: [declinedConsent(OPS_ORIGIN)],
    }),
  });
}
