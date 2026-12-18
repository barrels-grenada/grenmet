import { test as setup } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { isLoopbackApi } from "../../../../tests/kit/accounts";
import { REGISTER_ACCOUNT_INDEX } from "./eregister-accounts";
import { API_URL, signInToStorage } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// Signs the eRegister journey's account in through the API and saves the session
// as storage state (tests/kit, #3071). The account is the seeded first
// superuser, which exists only in a throwaway local database (scripts/verification/
// e2e-api.sh prepare); the kit refuses any other API for it.

setup("the eRegister observer is signed in through the API", async () => {
  if (!isLoopbackApi(API_URL)) {
    throw new Error(
      "The eRegister journey account exists only in a local database."
    );
  }
  // Not the journey stack (a developer's own API): sign nobody in, so the journey
  // skips instead of writing there.
  setup.skip(
    !(await isJourneyStack(API_URL)),
    "Not the browser-journeys API (#4342, review by 2027-01-31)."
  );
  const [account] = accountPool(processEnv);
  if (!account) {
    throw new Error("No e2e account is configured.");
  }
  await signInToStorage(REGISTER_ACCOUNT_INDEX, account);
});
