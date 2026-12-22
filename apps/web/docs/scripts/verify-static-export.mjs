// Checks the static export in out/ after `next build` (run by the build script).
// Fails the build when a page, a generated file or a header is missing, or when a
// server-only artefact (route handler, sign-in route, runtime config) was produced.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiBaseUrl } from "./static-export.mjs";

const MDX_EXTENSION = /\.mdx$/u;
const REPORT_ADDRESS = /report-uri |report-to |Reporting-Endpoints/iu;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "out");
const problems = [];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

/** Every content page, as the HTML file Next writes for it (index.html for /). */
function expectedPages() {
  const contentDir = path.join(root, "src", "content");
  return walk(contentDir)
    .filter((file) => file.endsWith(".mdx"))
    .map((file) => path.relative(contentDir, file).replaceAll("\\", "/"))
    .map((rel) => rel.replace(MDX_EXTENSION, ""))
    .map((slug) => (slug === "index" ? "index.html" : `${slug}.html`));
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
  ]) {
    if (!existsSync(path.join(out, file))) {
      problems.push(`missing ${file}`);
    }
  }
  // Only a static health document may live under api/ (the container smoke test
  // reads it); no sign-in or runtime-config output.
  if (
    existsSync(path.join(out, "auth")) ||
    existsSync(path.join(out, "runtime-env.js"))
  ) {
    problems.push(
      "server-only sign-in or runtime-config output must not be exported"
    );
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
  // The API origin is inlined into the client bundle at build time.
  const expectedApi = apiBaseUrl({
    CF_PAGES_BRANCH: process.env.CF_PAGES_BRANCH,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  });
  const files = walk(out);
  const bundled = files
    .filter((file) => file.endsWith(".js"))
    .some((file) => readFileSync(file, "utf8").includes(expectedApi));
  if (!bundled) {
    problems.push(
      `the client bundle does not contain the build API origin ${expectedApi}`
    );
  }
  for (const page of files.filter((file) => file.endsWith(".html"))) {
    if (readFileSync(page, "utf8").includes("runtime-env.js")) {
      problems.push(`${path.relative(out, page)} still loads /runtime-env.js`);
    }
  }
} else {
  problems.push("out/ is missing: next build did not produce a static export");
}

if (problems.length > 0) {
  console.error(`Static export check failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(
  `Static export OK: ${expectedPages().length} content pages in out/.`
);
