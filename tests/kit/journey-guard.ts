// The browser-journeys guard. It imports nothing, so scripts/guardrails/e2e-kit.test.mjs
// loads it directly. A journey may sign an account in, or request an emailed code,
// only on the stack scripts/verification/e2e-api.sh starts, which names its API
// project "... (browser journeys)" in the title of the unauthenticated API reference
// page. A developer's own API, or any other host, has no such title.

export const JOURNEY_MARKER = "(browser journeys)";

const TITLE = /<title>([^<]*)<\/title>/u;
const TRAILING_PATH = /\/api\/v1\/?$/u;

/** True when the API at `apiUrl` carries the journey marker. Unreachable is false. */
export async function hasJourneyMarker(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl.replace(TRAILING_PATH, "")}/scalar`);
  } catch {
    return false;
  }
  if (!response.ok) {
    return false;
  }
  const title = TITLE.exec(await response.text());
  return Boolean(title?.[1]?.includes(JOURNEY_MARKER));
}

/**
 * Resolves only on the journey stack. Anywhere else it throws before any
 * credential is sent or any code is requested, so nothing reaches a developer's
 * API or a real mailbox. Call it directly before each send, after any wait: another
 * API can take over the port meanwhile. The message names the origin, never a credential.
 */
export async function requireJourneyStack(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  if (await hasJourneyMarker(apiUrl, fetchImpl)) {
    return;
  }
  throw new Error(
    `Refusing to sign in: ${originOf(apiUrl)} is not the browser-journeys API (no "${JOURNEY_MARKER}" in its title). Start it with scripts/verification/e2e-api.sh serve, or point E2E_API_URL at that stack.`
  );
}

function originOf(apiUrl: string): string {
  try {
    return new URL(apiUrl).origin;
  } catch {
    return "the configured API";
  }
}
