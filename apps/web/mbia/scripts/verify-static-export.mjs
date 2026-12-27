// Checks the static export in out/ after `next build` (run by the build script).
// Fails the build when a page, a generated file or a header is missing, or when a
// server-only artefact (route handler, sign-in route, runtime config) was produced.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  redirectEntries,
  resolveStaticFile,
  staysOnSite,
} from "./serve-out.mjs";
import { inlinedApiProblem, loadBuildEnv } from "./static-export.mjs";

const REPORT_ADDRESS = /report-uri |report-to |Reporting-Endpoints/iu;
const DRAFT_FLAG = /^draft:\s*true\s*$/mu;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The same env files `next build` read: a value only in .env.local reached the bundle.
loadBuildEnv(root);
const out = path.join(root, "out");
const problems = [];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

/** Pages every build must contain: the hand-built routes and one index per section. */
const SECTIONS = [
  "travel",
  "at-the-airport",
  "business",
  "corporate",
  "development",
  "news",
];
const REQUIRED_PAGES = [
  "index.html",
  "flights.html",
  "airports.html",
  "airports/mbia.html",
  "airports/herbert-a-blaize.html",
  "airports/pearls.html",
  "contact.html",
  "requests.html",
  "requests/lost-property.html",
  "requests/passenger-assistance.html",
  "requests/feedback.html",
  "requests/filming-photography.html",
  "requests/late-opening.html",
  "requests/cold-storage.html",
  "privacy.html",
  ...SECTIONS.map((section) => `${section}.html`),
];

/** One article page per MDX file under content/<section>/<slug>.mdx. */
function articlePages() {
  const contentDir = path.join(root, "content");
  return walk(contentDir)
    .map((file) => path.relative(contentDir, file).replaceAll("\\", "/"))
    .filter((rel) => rel.endsWith(".mdx"))
    .filter(
      (rel) =>
        !DRAFT_FLAG.test(readFileSync(path.join(contentDir, rel), "utf8"))
    )
    .map((rel) => rel.replace(".mdx", ".html"));
}

function expectedPages() {
  return [...REQUIRED_PAGES, ...articlePages()];
}

if (existsSync(out) && statSync(out).isDirectory()) {
  for (const file of expectedPages()) {
    if (!existsSync(path.join(out, file))) {
      problems.push(`missing page ${file}`);
    }
  }
  for (const file of [
    "404.html",
    "sitemap.xml",
    "robots.txt",
    "llms.txt",
    "_headers",
    "_redirects",
  ]) {
    if (!existsSync(path.join(out, file))) {
      problems.push(`missing ${file}`);
    }
  }
  // An old address must forward to a page that is there, and not be a page itself.
  const redirectsFile = path.join(out, "_redirects");
  const redirects = redirectEntries(
    existsSync(redirectsFile) ? readFileSync(redirectsFile, "utf8") : ""
  );
  for (const [from, to] of redirects) {
    if (resolveStaticFile(out, from)) problems.push(`${from} is still a page`);
    if (!staysOnSite(to)) problems.push(`${from} forwards to another site`);
    else if (!resolveStaticFile(out, to)) {
      problems.push(`${from} forwards nowhere`);
    }
  }
  // Only a static health document may live under api/ (the container smoke test
  // reads it); no sign-in or runtime-config output.
  if (existsSync(path.join(out, "auth"))) {
    problems.push("server-only sign-in output must not be exported");
  }
  // The page loads /runtime-env.js: a static copy for Pages (the container
  // serves its own from its environment), written by pages-headers.mjs.
  if (!existsSync(path.join(out, "runtime-env.js"))) {
    problems.push("missing runtime-env.js (scripts/pages-headers.mjs)");
  }
  if (
    existsSync(path.join(out, "api")) &&
    readdirSync(path.join(out, "api")).some((name) => name !== "health")
  ) {
    problems.push("out/api may only hold the static health document");
  }
  // Source maps must not be published on Pages (next.config sets Sentry to delete them).
  const sourceMaps = walk(out).filter((file) => file.endsWith(".map"));
  if (sourceMaps.length > 0) {
    problems.push(
      `${sourceMaps.length} source map(s) in out/ would be published (first: ${path.relative(out, sourceMaps[0])})`
    );
  }
  const headersPath = path.join(out, "_headers");
  const headers = existsSync(headersPath)
    ? readFileSync(headersPath, "utf8")
    : "";
  if (
    !headers.includes("Content-Security-Policy-Report-Only: default-src 'self'")
  ) {
    problems.push(
      "out/_headers has no Content-Security-Policy-Report-Only header"
    );
  }
  // A static site has no report intake: no report address may ship (#2348).
  if (REPORT_ADDRESS.test(headers)) {
    problems.push(
      "out/_headers names a report address: a static site must not report straight to Sentry"
    );
  }
  // The API origin the client chunks inline must be the one this build is meant to
  // ship: exactly the production origin on a production Pages build.
  const files = walk(out);
  const chunks = files
    // Client chunks only: out/runtime-env.js is written from the same value, so it
    // would match even when every chunk Next built carries a different origin.
    .filter(
      (file) =>
        file.endsWith(".js") &&
        path.relative(out, file).split(path.sep)[0] === "_next"
    )
    .map((file) => readFileSync(file, "utf8"));
  const apiProblem = inlinedApiProblem(chunks, {
    CF_PAGES_BRANCH: process.env.CF_PAGES_BRANCH,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  });
  if (apiProblem) {
    problems.push(apiProblem);
  }
  for (const page of files.filter((file) => file.endsWith(".html"))) {
    if (!readFileSync(page, "utf8").includes("/runtime-env.js")) {
      problems.push(
        `${path.relative(out, page)} does not load /runtime-env.js`
      );
    }
  }
} else {
  problems.push("out/ is missing: next build did not produce a static export");
}

if (problems.length > 0) {
  console.error(`Static export check failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Static export OK: ${expectedPages().length} pages in out/.`);
