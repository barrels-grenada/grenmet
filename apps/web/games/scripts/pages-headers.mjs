// Run after `next build`: adds the CSP report address to out/_headers when the
// build has NEXT_PUBLIC_SENTRY_DSN (#2901). public/_headers is the policy for a
// build without one. No Sentry SDK runs on this static site.
import { readFileSync, writeFileSync } from "node:fs";
import {
  cspReportingFromEnv,
  withCspReporting,
} from "../../../../scripts/ops/csp-report-headers.mjs";

const base = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);
writeFileSync(
  new URL("../out/_headers", import.meta.url),
  withCspReporting(base, cspReportingFromEnv())
);
