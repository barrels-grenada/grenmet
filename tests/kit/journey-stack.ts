// The browser journeys publish real warnings and sign in a seeded superuser, so
// they run only against the stack scripts/verification/e2e-api.sh starts, never a
// developer's own API (whose worker may send real email or push). That script
// names the API project "... (browser journeys)" (PROJECT_NAME), which the
// unauthenticated API reference page carries in its <title>. A loopback host
// alone is not enough: an SSH port-forward to a real API is loopback too.

import { processEnv } from "./env";
import { hasJourneyMarker } from "./journey-guard";

/**
 * True on the journey stack. Elsewhere it is false (callers skip), except in CI,
 * where a missing marker means PROJECT_NAME drifted and must fail, not skip green.
 */
export async function isJourneyStack(apiUrl: string): Promise<boolean> {
  const found = await hasJourneyMarker(apiUrl);
  if (!found && processEnv.CI) {
    throw new Error("Journey stack marker missing in CI.");
  }
  return found;
}
