import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  needsStagingJourneys,
  STAGING_APP_PATHS,
  stagingDecision,
} from "./select-staging-journeys.mjs";

test("a change in an app a staging journey visits starts the job", () => {
  for (const app of ["auth", "account", "gms", "gaa-admin", "cap", "bookings"])
    assert.equal(needsStagingJourneys([`apps/web/${app}/src/a.ts`]), true, app);
  assert.equal(needsStagingJourneys(["apps/web/auth/src/a.ts"]), true);
});

test("the games app starts it although it is not an image", () => {
  assert.equal(needsStagingJourneys(["apps/web/games/src/a.ts"]), true);
});

test("the staging specs, the kit, the script and the workflow start it", () => {
  for (const path of [
    "tests/staging/public.spec.ts",
    "tests/kit/env.ts",
    "scripts/testing/staging-local.sh",
    ".github/workflows/e2e.yml",
  ])
    assert.equal(needsStagingJourneys([path]), true, path);
});

test("a shared package or the API starts it", () => {
  assert.equal(needsStagingJourneys(["packages/ui/src/a.ts"]), true);
  assert.equal(needsStagingJourneys(["apps/api/fastapi/src/auth/x.py"]), true);
});

test("a package only a phone app uses does not start it", () => {
  assert.equal(needsStagingJourneys(["packages/pwa-kit/src/a.ts"]), false);
});

test("documentation alone never starts it", () => {
  assert.equal(needsStagingJourneys(["docs/testing.md", "README.md"]), false);
  assert.equal(needsStagingJourneys(["apps/web/auth/README.md"]), false);
});

test("an app with no staging journey here does not start it", () => {
  assert.equal(needsStagingJourneys(["apps/web/barrels/src/a.ts"]), false);
  assert.equal(needsStagingJourneys(["apps/web/commit/content/a.mdx"]), false);
});

test("one relevant file among irrelevant ones starts it", () => {
  assert.equal(
    needsStagingJourneys(["apps/web/barrels/src/a.ts", "tests/kit/env.ts"]),
    true
  );
});

test("a diff that cannot be listed starts it (fail open)", () => {
  assert.equal(needsStagingJourneys(undefined), true);
  assert.equal(needsStagingJourneys([]), true);
});

test("the ci:full label starts it", () => {
  assert.equal(
    needsStagingJourneys(["apps/web/barrels/src/a.ts"], ["ci:full"]),
    true
  );
});

test("every app it names has a production build in the script", () => {
  const script = readFileSync("scripts/testing/staging-local.sh", "utf8");
  for (const path of STAGING_APP_PATHS) {
    const name = path.split("/").pop();
    assert.ok(script.includes(`@barrelsgd/web-${name}`), name);
  }
});

test("only a pull request into dev is narrowed", () => {
  const paths = ["apps/web/barrels/src/a.ts"];
  const event = { pull_request: { base: { ref: "dev" }, labels: [] } };
  assert.equal(
    stagingDecision(event, "pull_request", () => paths),
    false
  );
  assert.equal(
    stagingDecision(event, "push", () => paths),
    true
  );
  assert.equal(
    stagingDecision(
      { pull_request: { base: { ref: "staging" }, labels: [] } },
      "pull_request",
      () => paths
    ),
    true
  );
});

test("an error while listing the diff starts it", () => {
  const event = { pull_request: { base: { ref: "dev" }, labels: [] } };
  const broken = () => {
    throw new Error("no base");
  };
  assert.equal(stagingDecision(event, "pull_request", broken), true);
  assert.equal(stagingDecision(undefined, "pull_request", broken), true);
});
