import { test as setup } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { isLoopbackApi } from "../../../../tests/kit/accounts";
import { CAP_ACCOUNT_INDEX } from "./cap-accounts";
import { API_URL, signInToStorage } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// Signs the CAP desk journey's account in through the API and saves the session
// as storage state (tests/kit, #3070). The account is the seeded first
// superuser, which exists only in a throwaway local database (scripts/verification/
// e2e-api.sh prepare, which also seeds the CAP approval policy: scripts/
// seed_e2e_cap.py); the kit refuses any other API for it.

setup("the CAP desk account is signed in through the API", async () => {
  if (!isLoopbackApi(API_URL)) {
    throw new Error("The CAP journey account exists only in a local database.");
  }
  // Not the journey stack (a developer's own API): sign nobody in, so the journey
  // skips instead of publishing there.
  setup.skip(!(await isJourneyStack(API_URL)), "Not the browser-journeys API.");
  const [account] = accountPool(processEnv);
  if (!account) {
    throw new Error("No e2e account is configured.");
  }
  await signInToStorage(CAP_ACCOUNT_INDEX, account);
});
