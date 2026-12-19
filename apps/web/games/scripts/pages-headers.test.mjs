import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";

const base = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);

test("the headers stay report-only and gain the report address with a DSN", () => {
  assert.ok(
    !base.split("\n").some((l) => l.startsWith("  Content-Security-Policy:"))
  );
  const text = withCspReporting(base, {
    dsn: "https://examplekey@sentry.example.test/42",
    environment: "production",
  });
  const policy = text
    .split("\n")
    .find((l) => l.startsWith("  Content-Security-Policy-Report-Only:"));
  assert.ok(
    policy?.includes(
      "; report-uri https://sentry.example.test/api/42/security/"
    )
  );
  assert.ok(policy?.endsWith("; report-to csp-endpoint"));
  assert.ok(text.includes('\n  Reporting-Endpoints: csp-endpoint="'));
  assert.equal(withCspReporting(base, {}), base);
});
