// Every app that scrubs Sentry transactions must run the scrubber. With the SDK
// default `traceLifecycle: "stream"` (@sentry/nextjs 11) `beforeSendTransaction`
// is never called, so a config that sets it without `traceLifecycle` silently
// sends performance data unscrubbed (ADR-0037). This test fails if any app sets
// the hook without the static lifecycle, or sets the stream lifecycle at all.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WEB = join(root, "apps", "web");
const SOURCE = /\.(?:[cm]?[jt]sx?)$/u;
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".open-next",
  "dist",
  "build",
  "out",
]);
const SHARED_LIFECYCLE =
  /traceLifecycle:\s*(?:privacy\.)?sentryTraceLifecycle\b/u;
const STREAM_LIFECYCLE = /traceLifecycle:\s*["'`]stream["'`]/u;
const IGNORE_TRANSACTIONS = /\bignoreTransactions\s*:/u;

function walk(dir, found = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, found);
    else if (SOURCE.test(entry)) found.push(path);
  }
  return found;
}

const sources = walk(WEB).map((path) => ({
  file: relative(root, path),
  text: readFileSync(path, "utf8"),
}));
// signal and mbia are static exports (ADR-0073): they keep only the browser
// hook, so the count is 39 rather than 43.
const hookFiles = sources.filter(({ text }) =>
  text.includes("beforeSendTransaction")
);

test("the scrubbing hook is found in the instrumented apps", () => {
  assert.ok(
    hookFiles.length >= 39,
    `expected the Sentry configs to set beforeSendTransaction, found ${hookFiles.length}`
  );
});

test("every file that sets beforeSendTransaction also sets the static trace lifecycle", () => {
  for (const { file, text } of hookFiles) {
    assert.match(
      text,
      SHARED_LIFECYCLE,
      `${file}: beforeSendTransaction is ignored unless traceLifecycle is static; add \`traceLifecycle: sentryTraceLifecycle\``
    );
  }
});

test("no web source sets the stream trace lifecycle or the ignored transaction options", () => {
  for (const { file, text } of sources) {
    assert.doesNotMatch(
      text,
      STREAM_LIFECYCLE,
      `${file}: traceLifecycle "stream" makes beforeSendTransaction a no-op`
    );
    assert.doesNotMatch(
      text,
      IGNORE_TRANSACTIONS,
      `${file}: ignoreTransactions is ignored unless traceLifecycle is static; use ignoreSpans`
    );
  }
});
