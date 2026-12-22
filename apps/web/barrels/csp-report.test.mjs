import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { withCspReporting } from "../../../scripts/ops/csp-report-headers.mjs";

const build = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
const vercel = JSON.parse(
  readFileSync(new URL("./vercel.json", import.meta.url), "utf8")
);

test("build.mjs sends _headers through the CSP report helper (#2901)", () => {
  assert.ok(build.includes("withCspReporting(headerRules.join"));
  assert.ok(build.includes("cspReportingFromEnv()"));
});

test("the barrels policy names no report address, DSN or not (#2348)", () => {
  const csp = vercel.headers[0].headers.find(
    (header) => header.key === "Content-Security-Policy"
  );
  const source = `/*\n  Content-Security-Policy: ${csp.value}\n`;
  const text = withCspReporting(source, {
    dsn: "https://examplekey@sentry.example.test/42",
  });
  assert.equal(text, source);
  assert.ok(!text.includes("report-"));
});
