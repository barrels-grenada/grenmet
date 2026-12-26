import { test as setup } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { isLoopbackApi } from "../../../../tests/kit/accounts";
import {
  REGISTER_ACCOUNT_INDEX,
  REGISTER_OBSERVER,
  REGISTER_REVIEWER,
} from "./eregister-accounts";
import { API_URL, signInToStorage } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// The journeys use the seeded superuser for the WIS2 transfer and two separate
// role accounts for the record-only rehearsal. The kit stores their API sessions.

setup(
  "the eRegister journey accounts are signed in through the API",
  async () => {
    if (!isLoopbackApi(API_URL)) {
      throw new Error(
        "The eRegister journey account exists only in a local database."
      );
    }
    // Not the journey stack (a developer's own API): sign nobody in, so the journey
    // skips instead of writing there.
    setup.skip(
      !(await isJourneyStack(API_URL)),
      "Not the browser-journeys API (fails in CI, #4342)."
    );
    const [account] = accountPool(processEnv);
    if (!account) {
      throw new Error("No e2e account is configured.");
    }
    await signInToStorage(REGISTER_ACCOUNT_INDEX, account);
    for (const fixture of [REGISTER_OBSERVER, REGISTER_REVIEWER]) {
      await signInToStorage(fixture.index, fixture.account);
    }
  }
);
