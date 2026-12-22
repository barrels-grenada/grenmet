// Cloudflare Pages headers for the static export (run after `next build`).
//
// public/_headers is copied into out/ and holds the policy for a build without a
// Sentry DSN. The production build has one, and Sentry's ingest origin must be
// added to connect-src so the browser SDK is not reported as a violation. The
// policy names no report address: a static site has no report intake, and a
// browser must not report straight to Sentry (ADR-0037, #2348). The additions
// come from the same shared builder as the policy (packages/ui
// content-security-policy). Run from apps/web/signal.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contentSecurityPolicyHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { publicEnvScript } from "./runtime-env.mjs";
import {
  apiBaseUrl,
  assertNodeRuntime,
  loadBuildEnv,
} from "./static-export.mjs";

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

/**
 * The Pages build's `/runtime-env.js`: the build variables, with the API origin
 * the branch rule chose. The container replaces it with its own environment.
 */
export function buildRuntimeEnv(env) {
  return publicEnvScript({ ...env, NEXT_PUBLIC_API_URL: apiBaseUrl(env) });
}

if (import.meta.main) {
  loadBuildEnv(fileURLToPath(new URL("..", import.meta.url)));
  writeFileSync(
    new URL("../out/runtime-env.js", import.meta.url),
    buildRuntimeEnv(process.env)
  );
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (dsn) {
    const reportingEntries = contentSecurityPolicyHeaders({
      app: "signal",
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
