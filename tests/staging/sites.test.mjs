import assert from "node:assert/strict";
import { test } from "node:test";
import { isAbortedAnalyticsLoad } from "./sites.ts";

const aborted = "Failed to load resource: net::ERR_FAILED";

test("the smoke's own aborted analytics load is dropped", () => {
  for (const source of [
    "https://static.cloudflareinsights.com/beacon.min.[redacted]",
    "https://barrels.gd/cdn-cgi/rum",
    "https://www.googletagmanager.com/gtag/js",
  ]) {
    assert.equal(
      isAbortedAnalyticsLoad({
        kind: "console-error",
        detail: aborted,
        source,
      }),
      true,
      source
    );
  }
});

test("the same line from a site's own resource still fails", () => {
  assert.equal(
    isAbortedAnalyticsLoad({
      kind: "console-error",
      detail: aborted,
      source: "https://barrels.gd/_next/static/chunks/main.js",
    }),
    false
  );
});

test("any other error from an analytics host still fails", () => {
  const source = "https://static.cloudflareinsights.com/beacon.min.[redacted]";
  assert.equal(
    isAbortedAnalyticsLoad({
      kind: "console-error",
      detail: "Uncaught TypeError: x is not a function",
      source,
    }),
    false
  );
  assert.equal(
    isAbortedAnalyticsLoad({ kind: "page-error", detail: aborted, source }),
    false
  );
  assert.equal(
    isAbortedAnalyticsLoad({ kind: "request", detail: aborted, source }),
    false
  );
});
