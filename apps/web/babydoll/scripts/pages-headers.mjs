// Run after `next build`: writes out/_headers from public/_headers with any CSP
// report address removed. A static site has no report intake, and a browser must
// not report straight to the error service (ADR-0037, #2348). No Sentry SDK runs
// on this static site. On a test copy it also replaces the booking address
// (test-copy.mjs).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";
import { rewriteTestCopy } from "./test-copy.mjs";

const base = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);
writeFileSync(
  new URL("../out/_headers", import.meta.url),
  withCspReporting(base)
);
rewriteTestCopy(
  fileURLToPath(new URL("../out", import.meta.url)),
  process.env.CF_PAGES_BRANCH
);
