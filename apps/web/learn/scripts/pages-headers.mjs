// Run after `next build`: writes out/_headers from public/_headers with any CSP
// report address removed. A static site has no report intake, and a browser must
// not report straight to the error service (ADR-0037, #2348). No Sentry SDK runs
// on this static site.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";
import { env } from "../src/env.ts";

const base = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);
writeFileSync(
  new URL("../out/_headers", import.meta.url),
  withCspReporting(base)
);

// The pictures of the Digital Grenada game are public files, so Next.js copies
// them even into a build that leaves the game out.
if (!env.SHOW_ISLAND) {
  rmSync(new URL("../out/island", import.meta.url), {
    force: true,
    recursive: true,
  });
}
