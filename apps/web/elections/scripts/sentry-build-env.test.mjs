import assert from "node:assert/strict";
import { test } from "node:test";
import { sentryBuildEnv } from "./sentry-build-env.mjs";

test("Pages builds name their environment and release", () => {
  assert.deepEqual(
    sentryBuildEnv({ CF_PAGES_BRANCH: "main", CF_PAGES_COMMIT_SHA: "abc123" }),
    {
      NEXT_PUBLIC_RELEASE: "sha-abc123",
      NEXT_PUBLIC_SENTRY_ENVIRONMENT: "production",
    }
  );
  assert.equal(
    sentryBuildEnv({ CF_PAGES_BRANCH: "staging" })
      .NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    "staging"
  );
});

test("a preview is never labelled production", () => {
  for (const branch of ["dev", "main-fix", "claude/x"])
    assert.equal(
      sentryBuildEnv({ CF_PAGES_BRANCH: branch })
        .NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      "preview"
    );
});

test("a value from the build settings wins, and a local build adds nothing", () => {
  assert.deepEqual(
    sentryBuildEnv({
      CF_PAGES_BRANCH: "main",
      NEXT_PUBLIC_RELEASE: "v1",
      NEXT_PUBLIC_SENTRY_ENVIRONMENT: "test",
    }),
    { NEXT_PUBLIC_RELEASE: "v1", NEXT_PUBLIC_SENTRY_ENVIRONMENT: "test" }
  );
  assert.deepEqual(sentryBuildEnv({}), {});
});
