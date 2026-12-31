import assert from "node:assert/strict";
import { test } from "node:test";
import { withCspReporting } from "./csp-report-headers.mjs";

const BASE = [
  "/*",
  "  X-Frame-Options: DENY",
  "  Content-Security-Policy-Report-Only: default-src 'self'; object-src 'none'",
  "",
].join("\n");

test("a policy without a report address is left as it is", () => {
  assert.equal(withCspReporting(BASE), BASE);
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
