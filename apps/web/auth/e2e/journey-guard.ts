import { processEnv } from "../../../../tests/kit";
import { requireJourneyStack } from "../../../../tests/kit/journey-guard";

// A page-based credential or code request is allowed only on the browser-journeys
// stack (tests/kit/journey-guard.ts). The auth server is started with the same
// API origin (playwright.config.ts pins AUTH_API_URL from this value), so the probe
// checks the API the page's credentials really reach.
export const JOURNEY_API_URL =
  processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
export const AUTH_API_ORIGIN = new URL(JOURNEY_API_URL).origin;

export function requireJourneyApi(): Promise<void> {
  return requireJourneyStack(JOURNEY_API_URL);
}
