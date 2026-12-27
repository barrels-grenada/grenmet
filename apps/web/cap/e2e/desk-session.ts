import type { Browser, BrowserContext } from "@playwright/test";
import type { E2eAccount } from "../../../../tests/kit";
import {
  accountPool,
  declinedConsent,
  processEnv,
  sessionStorageState,
  signInViaApi,
} from "../../../../tests/kit";
import { isLoopbackApi } from "../../../../tests/kit/accounts";
import { isJourneyStack } from "../../../../tests/kit/journey-stack";

// Shared by the CAP desk journeys (helper, not a spec). The seeded first
// superuser signs in through the API, as the gaa-admin CAP setup does, and the
// session is set as the desk's own cookie (CAP_SESSION_COOKIE_NAME default in
// src/lib/env.ts). Runs only on the browser-journeys stack; elsewhere it returns
// null and the journey skips.

export const CAP_ORIGIN = "http://localhost:3010";

// The least-privilege forecaster: not a superuser, only the cap-author,
// cap-approver and cap-publisher roles. Created by
// apps/api/fastapi/scripts/seed_e2e_cap.py (run by scripts/verification/e2e-api.sh);
// the password is a placeholder that exists only in a throwaway local database.
export const FORECASTER: E2eAccount = {
  email: "e2e.forecaster@example.com",
  password: "e2e-cap-pass-123",
};
const DESK_COOKIE = "cap_desk_session";
const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";

/** A signed-in desk context for the seeded superuser, or null off the journey stack. */
export function deskContext(browser: Browser): Promise<BrowserContext | null> {
  return contextFor(browser, () => {
    const [account] = accountPool(processEnv);
    return account;
  });
}

/** The same for the forecaster, who holds only the three CAP console roles. */
export function forecasterContext(
  browser: Browser
): Promise<BrowserContext | null> {
  return contextFor(browser, () => FORECASTER);
}

/**
 * What the desk's own page sends with a change, for a change that a journey makes
 * itself: the origin and the account that the page was opened for.
 */
export async function deskWriteHeaders(
  context: BrowserContext
): Promise<Record<string, string>> {
  const page = await context.newPage();
  try {
    await page.goto("/desk");
    const account = await page
      .locator("[data-account]")
      .getAttribute("data-account");
    return { origin: CAP_ORIGIN, "x-page-account": account ?? "" };
  } finally {
    await page.close();
  }
}

async function contextFor(
  browser: Browser,
  pick: () => E2eAccount | undefined
): Promise<BrowserContext | null> {
  // The stack check comes first: an API that is down or is not the journeys
  // stack skips the journey here, before the local-database guard applies.
  if (!(await isJourneyStack(API_URL))) {
    return null;
  }
  if (!isLoopbackApi(API_URL)) {
    throw new Error("The CAP journey account exists only in a local database.");
  }
  const account = pick();
  if (!account) {
    throw new Error("No e2e account is configured.");
  }
  const session = await signInViaApi(API_URL, account);
  return browser.newContext({
    baseURL: CAP_ORIGIN,
    storageState: sessionStorageState({
      cookieName: DESK_COOKIE,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      origin: CAP_ORIGIN,
      origins: [declinedConsent(CAP_ORIGIN)],
    }),
  });
}
