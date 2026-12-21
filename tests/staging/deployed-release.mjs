// The commit staging serves, read from the API ready response (#3063,
// ADR-0081). The journeys test the commit staging deployed, so they stop when
// staging serves another one, and fail as "staging changed" (not as a test
// failure) when a deploy lands mid-run. Plain fetch, no dependencies; nothing
// here prints a credential.

const REQUEST_TIMEOUT_MS = 20_000;
const FULL_SHA = /^[0-9a-f]{40}$/u;

/** The ready URL of the staging API on a staging domain. */
export function readyUrl(domain) {
  return `https://api.${domain}/api/v1/utils/ready/`;
}

/**
 * The deployed release (commit SHA) from the ready response, or "" when the
 * API does not report one. Throws when staging cannot be read.
 */
export async function readDeployedRelease({
  domain = "staging.barrels.gd",
  fetchImpl = fetch,
} = {}) {
  // The API host is open (a Cloudflare Access bypass: browser apps call it
  // cross-origin), so the ready read carries no credential.
  const response = await fetchImpl(readyUrl(domain), {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`The staging API answered ${response.status} on ready.`);
  }
  const body = await response.json();
  return typeof body.release === "string" ? body.release : "";
}

/**
 * Before the run: staging must serve `expected`. A deploy may still be
 * settling, so a different value is re-read until `waitMs` passes. Throws a
 * clear message; returns nothing when the run may start. With no expected
 * commit (a manual run), nothing is checked.
 */
export async function assertServes(expected, options = {}) {
  const {
    waitMs = 180_000,
    pollMs = 15_000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
    ...read
  } = options;
  if (!expected) {
    return;
  }
  if (!FULL_SHA.test(expected)) {
    throw new Error("STAGING_SHA is not a full 40 character commit SHA.");
  }
  const deadline = now() + waitMs;
  let seen = "";
  while (true) {
    try {
      seen = await readDeployedRelease(read);
    } catch (error) {
      seen = `unreadable (${error.message})`;
    }
    if (seen === expected) {
      return;
    }
    if (now() >= deadline) {
      break;
    }
    await sleep(pollMs);
  }
  throw new Error(
    `Aborted without testing: staging serves ${describe(seen)}, not the commit under test (${expected.slice(0, 9)}).`
  );
}

/** After the run: staging must still serve `expected`. */
export async function assertUnchanged(expected, options = {}) {
  if (!expected) {
    return;
  }
  let seen;
  try {
    seen = await readDeployedRelease(options);
  } catch (error) {
    seen = `unreadable (${error.message})`;
  }
  if (seen !== expected) {
    throw new Error(
      `Staging changed during the run: it now serves ${describe(seen)}, not ${expected.slice(0, 9)}. The results do not describe one commit; re-run the journeys.`
    );
  }
}

function describe(value) {
  if (!value) {
    return "no reported release";
  }
  return FULL_SHA.test(value) ? value.slice(0, 9) : value;
}

/**
 * What the global setup and teardown need, taken from the Playwright config
 * (playwright.config.ts reads the environment once): the commit under test, the
 * staging domain. Nothing is read from the environment here.
 */
export function optionsFrom(config) {
  const use = config.projects[0]?.use ?? {};
  return {
    sha: config.metadata?.stagingSha,
    domain: use.stagingDomain,
  };
}
