// Runs after `next build` and finishes out/:
// 1. writes out/_headers from public/_headers, with any CSP report address
//    removed (a static site has no report intake, and a browser must not report
//    straight to the error service: ADR-0037, #2348) and noindex until launch;
// 2. deletes the pages and documents of the sections that are switched off, and
//    the sitemap before the launch;
// 3. fails when a page still links to something deleted, or was built with
//    another launch setting than the headers;
// 4. on a test copy, moves links to other Barrels sites (the airport website and
//    its forms) to their staging copies.
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  isTestCopy,
  withStagingAddresses,
} from "../../../../packages/ui/src/lib/staging-address.ts";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";
import { DEFAULT_SITE_URL, parseEnv } from "../src/env.ts";
import { CMS_SNAPSHOT } from "../src/lib/news.ts";
import { shownSections } from "../src/lib/sections.ts";
import {
  agreesOnIndexing,
  hiddenFiles,
  linksToHidden,
  pageAddress,
  withIndexing,
} from "./export-rules.mjs";
import { loadBuildEnv } from "./load-env.mjs";

// Without it an older Node would skip the clean-up below and still end well.
if (typeof import.meta.main !== "boolean") {
  throw new Error(
    `Requires Node.js 24.2 or later; found ${process.version}. Pages builds set NODE_VERSION=24.`
  );
}

const LINKING_FILE = /\.(?:html|js|txt)$/u;

/** Moves every link to a live Barrels site to its staging copy. */
function linkToStaging(out) {
  for (const file of readdirSync(out, { recursive: true })) {
    if (!LINKING_FILE.test(file)) continue;
    const target = path.join(out, file);
    writeFileSync(target, withStagingAddresses(readFileSync(target, "utf8")));
  }
}

/** Finishes `<root>/out`. `settings` are the ones `next build` read. */
export function finishExport(root, settings, articles) {
  const out = path.join(root, "out");
  const launched = settings.GAA_LAUNCHED;
  const shown = shownSections(settings, articles);

  writeFileSync(
    path.join(out, "_headers"),
    withIndexing(
      withCspReporting(
        readFileSync(path.join(root, "public/_headers"), "utf8")
      ),
      launched
    )
  );
  for (const file of hiddenFiles(shown, launched)) {
    rmSync(path.join(out, file), { force: true, recursive: true });
  }

  const origins = [settings.GAA_SITE_URL, DEFAULT_SITE_URL];
  const problems = readdirSync(out, { recursive: true })
    .filter((file) => file.endsWith(".html"))
    .flatMap((file) => {
      const html = readFileSync(path.join(out, file), "utf8");
      return [
        ...linksToHidden(html, pageAddress(file), origins, shown).map(
          (address) => `${file} links to ${address}, which is switched off`
        ),
        ...(agreesOnIndexing(file, html, launched)
          ? []
          : [`${file} was built with another GAA_LAUNCHED`]),
      ];
    });
  if (launched && !existsSync(path.join(out, "sitemap.xml"))) {
    problems.push("sitemap.xml is missing");
  }
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
}

if (import.meta.main) {
  // Another folder than the app's own only in the tests.
  const root = path.resolve(
    process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url))
  );
  loadBuildEnv(root);
  const { allNews } = await import(
    pathToFileURL(path.join(root, ".content-collections/generated/index.js"))
      .href
  );
  const settings = parseEnv(process.env);
  let articles = allNews.length;
  if (settings.GAA_SHOW_NEWS && settings.GAA_CMS_URL) {
    const cms = JSON.parse(readFileSync(path.join(root, CMS_SNAPSHOT), "utf8"));
    if (!Array.isArray(cms))
      throw new Error("GAA CMS news snapshot is missing");
    articles = cms.length;
  }
  finishExport(root, settings, articles);
  if (isTestCopy(process.env.CF_PAGES_BRANCH)) {
    linkToStaging(path.join(root, "out"));
  }
}
