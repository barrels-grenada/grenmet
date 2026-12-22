import assert from "node:assert/strict";
import { test } from "node:test";
import { withCspReporting } from "./csp-report-headers.mjs";

const DSN = "https://examplekey@sentry.example.test/42";
const BASE = [
  "/*",
  "  X-Frame-Options: DENY",
  "  Content-Security-Policy-Report-Only: default-src 'self'; object-src 'none'",
  "",
].join("\n");

test("a DSN adds no report address", () => {
  assert.equal(withCspReporting(BASE, { dsn: DSN }), BASE);
});

test("a report address already in the file is removed", () => {
  const withAddress = [
    "/*",
    "  X-Frame-Options: DENY",
    "  Content-Security-Policy-Report-Only: default-src 'self'; object-src 'none'; report-uri https://sentry.example.test/x; report-to csp-endpoint",
    '  Reporting-Endpoints: csp-endpoint="https://sentry.example.test/x"',
    "",
  ].join("\n");
  assert.equal(withCspReporting(withAddress), BASE);
});
