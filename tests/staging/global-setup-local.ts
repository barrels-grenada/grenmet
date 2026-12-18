import { processEnv } from "../kit/env";
import { isJourneyStack } from "../kit/journey-stack";

// The journeys API (e2e-api.sh); E2E_API_URL moves it off 8000 when a dev API holds that port.
const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000";

/**
 * STAGING_TARGET=local: stop the run, untested, unless the API on 8000 is the
 * journeys stack scripts/verification/e2e-api.sh starts. These specs sign in
 * with the seeded superuser, so they never run against a developer's own API.
 * (The deployed-release check of global-setup.mjs is for staging only.)
 */
export default async function globalSetup(): Promise<void> {
  if (!(await isJourneyStack(API_URL))) {
    throw new Error(
      `STAGING_TARGET=local needs the journeys stack on ${API_URL} (bash scripts/verification/e2e-api.sh prepare, then serve).`
    );
  }
}
