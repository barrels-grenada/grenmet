// The API accepts ten sign-ins a minute from one address (`/auth/sessions`), and in
// CI every suite signs in from the same one. A sign-in of the kit waits for its turn
// instead of failing. It imports nothing, so scripts/guardrails/e2e-kit.test.mjs can
// load it directly.

const TOO_MANY_REQUESTS = 429;
/** Together just over the API's one-minute window. */
export const LIMIT_WAITS_MS: readonly number[] = [
  15_000, 15_000, 15_000, 20_000,
];

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Sends the request, and again after each wait while the answer is 429. Returns the
 * last answer, so a limit that does not lift within the window still fails the caller.
 */
export async function waitOutTheLimit(
  send: () => Promise<Response>,
  wait: (ms: number) => Promise<void> = sleep
): Promise<Response> {
  let response = await send();
  for (const ms of LIMIT_WAITS_MS) {
    if (response.status !== TOO_MANY_REQUESTS) return response;
    // One after another on purpose: each try waits for the one before it.
    await wait(ms);
    response = await send();
  }
  return response;
}
