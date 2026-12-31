// Cloudflare Pages headers for the static export (run after `next build`).
//
// public/_headers is copied into out/ and holds the policy for a build without a
// Sentry DSN. The production build has one, and Sentry's ingest origin must be
// added to connect-src so the browser SDK is not reported as a violation. The
// policy names no report address: a static site has no report intake, and a
// browser must not report straight to Sentry (ADR-0037, #2348). The additions
// come from the same shared builder as the policy (packages/ui
// content-security-policy). Run from apps/web/docs.

import { readFileSync, writeFileSync } from "node:fs";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { assertNodeRuntime } from "./static-export.mjs";

// Fails loudly on Node below 24.2 rather than silently skipping the work below.
assertNodeRuntime(process.versions.node, typeof import.meta.main === "boolean");

const REPORT_ONLY = "  Content-Security-Policy-Report-Only:";

/**
 * Merges the built headers into a `_headers` file. The base file's report-only
 * policy is replaced by the built one; the other header lines are kept.
 */
export function withReporting(baseText, reportingEntries) {
  const replacesPolicy = reportingEntries.some(
    (entry) => entry.key === "Content-Security-Policy-Report-Only"
  );
  const kept = baseText
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("  ") &&
        !(replacesPolicy && line.startsWith(REPORT_ONLY))
    );
  const added = reportingEntries.map(
    (entry) => `  ${entry.key}: ${entry.value}`
  );
  return ["/*", ...kept, ...added, ""].join("\n");
}

if (import.meta.main) {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (dsn) {
    const reportingEntries = contentSecurityPolicyHeaders({
      app: "docs",
      dsn,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
      isProduction: true,
    });
    const baseText = readFileSync(
      new URL("../public/_headers", import.meta.url),
      "utf8"
    );
    writeFileSync(
      new URL("../out/_headers", import.meta.url),
      withReporting(baseText, reportingEntries)
    );
  }
}
