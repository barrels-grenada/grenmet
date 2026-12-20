import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertServes,
  assertUnchanged,
  optionsFrom,
  readDeployedRelease,
  readyUrl,
} from "../../tests/staging/deployed-release.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const smoke = readFileSync(
  new URL("../../.github/workflows/staging-smoke.yml", import.meta.url),
  "utf8"
);
const ABORTED =
  /Aborted without testing: staging serves fedcba987, not the commit under test \(012345678\)/u;
const NO_RELEASE = /no reported release/u;
const CHANGED = /Staging changed during the run/u;
const FORTY = /40 character/u;
const CHECKOUT_REF = /ref: \$\{\{ needs\.resolve\.outputs\.sha \}\}/u;
const PASSES_SHA =
  /STAGING_SHA: \$\{\{ needs\.resolve\.outputs\.sha \}\}/u;
const PACKAGES_WRITE = /packages: write/u;
const READ_ONLY = /permissions:\n {6}contents: read\n {4}steps:/u;
const ANY_WRITE = /: write/u;

function fakeFetch(...releases) {
  const queue = [...releases];
  return () => {
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) {
      return Promise.reject(next);
    }
    return Promise.resolve({
      ok: next !== 503,
      status: next === 503 ? 503 : 200,
      json: () =>
        Promise.resolve(
          next ? { status: "ready", release: next } : { status: "ready" }
        ),
    });
  };
}

function clock() {
  let now = 0;
  return {
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
  };
}

test("the ready URL is the staging API's", () => {
  assert.equal(
    readyUrl("staging.barrels.gd"),
    "https://api.staging.barrels.gd/api/v1/utils/ready/"
  );
});

test("a missing release reads as empty", async () => {
  assert.equal(await readDeployedRelease({ fetchImpl: fakeFetch("") }), "");
});

test("a run on a commit staging does not serve aborts without testing", async () => {
  await assert.rejects(
    assertServes(SHA, {
      fetchImpl: fakeFetch(OTHER),
      waitMs: 30_000,
      pollMs: 15_000,
      ...clock(),
    }),
    ABORTED
  );
});

test("a deploy still settling is waited for", async () => {
  await assertServes(SHA, {
    fetchImpl: fakeFetch(OTHER, 503, SHA),
    waitMs: 60_000,
    pollMs: 15_000,
    ...clock(),
  });
});

test("an API that reports no release aborts too", async () => {
  await assert.rejects(
    assertServes(SHA, { fetchImpl: fakeFetch(""), waitMs: 0 }),
    NO_RELEASE
  );
});

test("a manual run with no commit checks nothing", async () => {
  await assertServes(undefined, { fetchImpl: fakeFetch(OTHER) });
  await assertUnchanged("", { fetchImpl: fakeFetch(OTHER) });
});

test("a deploy during the run fails as staging changed", async () => {
  await assertUnchanged(SHA, { fetchImpl: fakeFetch(SHA) });
  await assert.rejects(
    assertUnchanged(SHA, { fetchImpl: fakeFetch(OTHER) }),
    CHANGED
  );
  await assert.rejects(
    assertUnchanged(SHA, { fetchImpl: fakeFetch(new Error("boom")) }),
    CHANGED
  );
});

test("a malformed commit is refused", async () => {
  await assert.rejects(assertServes("main"), FORTY);
});

test("the options come from the Playwright config, credential included only as basic auth", () => {
  const config = {
    metadata: { stagingSha: SHA },
    projects: [
      {
        use: {
          stagingDomain: "staging.barrels.gd",
          httpCredentials: { username: "user", password: "pass" },
        },
      },
    ],
  };
  assert.deepEqual(optionsFrom(config), {
    sha: SHA,
    domain: "staging.barrels.gd",
    basicAuth: "user:pass",
  });
  assert.equal(optionsFrom({ projects: [] }).sha, undefined);
});

test("the journeys job checks out the deployed commit and passes it on", () => {
  const journeys = smoke.slice(smoke.indexOf("\n  journeys:"));
  const job = journeys.slice(0, journeys.indexOf("\n  verify:"));
  assert.match(job, CHECKOUT_REF);
  assert.match(job, PASSES_SHA);
  assert.doesNotMatch(job, PACKAGES_WRITE);
  assert.match(job, READ_ONLY);
  assert.doesNotMatch(job, ANY_WRITE);
});
