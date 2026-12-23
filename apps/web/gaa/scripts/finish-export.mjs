// Runs after `next build`:
// 1. writes out/_headers from public/_headers, with any CSP report address
//    removed (a static site has no report intake, and a browser must not report
//    straight to the error service: ADR-0037, #2348) and noindex until launch;
// 2. deletes the pages of the sections that are switched off, and the sitemap
//    before the launch;
// 3. fails when a page still links to a deleted one.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";
import { env } from "../src/env.ts";
import { hiddenFiles, linksToHidden, withIndexing } from "./export-rules.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const out = join(app, "out");

writeFileSync(
  join(out, "_headers"),
  withIndexing(
    withCspReporting(readFileSync(join(app, "public/_headers"), "utf8")),
    env.GAA_LAUNCHED
  )
);

for (const file of hiddenFiles(env)) {
  rmSync(join(out, file), { force: true, recursive: true });
}

const broken = readdirSync(out, { recursive: true })
  .filter((file) => file.endsWith(".html"))
  .flatMap((file) =>
    linksToHidden(readFileSync(join(out, file), "utf8"), env).map(
      (page) => `${file} links to ${page}, which is switched off`
    )
  );
if (broken.length > 0) {
  throw new Error(broken.join("\n"));
}
