import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildContentSecurityPolicy,
  contentSecurityPolicyHeaders,
} from "@barrelsgd/ui/lib/content-security-policy";
import { withReporting } from "./pages-headers.mjs";

const baseText = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);
const DSN = "https://examplekey@sentry.example.test/42";
const REPORT_URI_PATTERN =
  /report-uri https:\/\/sentry\.example\.test\/api\/42\/security/u;
const CONNECT_SENTRY_PATTERN =
  /connect-src 'self' .*https:\/\/sentry\.example\.test/u;
const PRODUCTION_CONNECT = /connect-src [^;]*https:\/\/api\.barrels\.gd/u;
const STAGING_CONNECT = /connect-src [^;]*https:\/\/api\.staging\.barrels\.gd/u;

test("public/_headers carries the shared report-only mbia policy for every path", () => {
  const policy = buildContentSecurityPolicy({ app: "mbia" });
  const lines = baseText.split("\n");
  assert.equal(lines[0], "/*");
  assert.ok(lines.includes(`  Content-Security-Policy-Report-Only: ${policy}`));
  assert.ok(lines.includes("  X-Content-Type-Options: nosniff"));
  // Report-only until the clean report window (docs/security.md): never enforced.
  assert.ok(
    !lines.some((line) => line.startsWith("  Content-Security-Policy:"))
  );
});

test("the policy lets the browser reach the flight board and contact API", () => {
  const policy = buildContentSecurityPolicy({ app: "mbia" });
  assert.match(policy, PRODUCTION_CONNECT);
  assert.match(policy, STAGING_CONNECT);
});

test("the Sentry DSN adds report-uri, the reporting endpoint and the ingest origin", () => {
  const reporting = contentSecurityPolicyHeaders({
    app: "mbia",
    dsn: DSN,
    environment: "production",
    isProduction: true,
  });
  const lines = withReporting(baseText, reporting).split("\n");
  assert.equal(lines[0], "/*");
  const policyLines = lines.filter((line) =>
    line.startsWith("  Content-Security-Policy-Report-Only:")
  );
  assert.equal(policyLines.length, 1);
  assert.match(policyLines[0] ?? "", REPORT_URI_PATTERN);
  assert.match(policyLines[0] ?? "", CONNECT_SENTRY_PATTERN);
  assert.ok(
    lines.some((line) =>
      line.startsWith("  Reporting-Endpoints: csp-endpoint=")
    )
  );
  assert.ok(lines.includes("  X-Frame-Options: DENY"));
});
