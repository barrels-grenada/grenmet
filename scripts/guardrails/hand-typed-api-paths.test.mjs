// Web apps call the API through the generated client (ADR-0004, #2873). An API
// address typed by hand is not checked by types, so a renamed route breaks
// only at run time. Counts per app may only go down.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The snapshot. Lower a number when you move calls to the generated client;
// never raise one.
const BASELINE = {
  // The public warnings read that #4893 adds (`load-public-warnings.ts`).
  ops: 1,
  account: 19,
  admin: 62,
  auth: 41,
  barrels: 4,
  bookings: 1,
  cap: 52,
  cms: 4,
  events: 3,
  // Three of these reached dev on 23 December, before this guard did.
  "gaa-admin": 54,
  gms: 8,
  gmsdash: 8,
  hr: 83,
};

const SOURCE =
  /^apps\/web\/([^/]+)\/(?!.*(?:\.test\.|\.spec\.|__tests__\/|(?:^|\/)(?:e2e|src\/test)\/)).*\.[cm]?[jt]sx?$/u;
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gmu;
// A quoted or template string that starts like a path; `${…}` may nest once.
const LITERAL =
  /(["'`])((?:\$\{(?:[^{}]|\{[^{}]*\})*\})*\/(?:\$\{(?:[^{}]|\{[^{}]*\})*\}|(?!\1)[^\\\n])*)\1/gu;
const INTERPOLATION = /\$\{(?:[^{}]|\{[^{}]*\})*\}/gu;
const PREFIX = /^\**(?:\/api\/v1)?\//u;
const QUERY = /\?.*$/u;
// `/logs${query}`: a value glued to the last word is a query, not a segment.
const GLUED_TAIL = /(?<=[^/])\*$/u;
const PARAM = /^\{.*\}$/u;

const PAGE_FILE =
  /^apps\/web\/([^/]+)\/src\/app\/(.*?)(?:page|route)\.[jt]sx?$/u;
const LIBRARY_FILE = /\/src\/lib\//u;

/** Each app's own page and route addresses, as segments. */
export function pageRoutes(files) {
  const routes = {};
  for (const file of files) {
    const [, app, folder] = PAGE_FILE.exec(file) ?? [];
    if (!app) continue;
    routes[app] ??= [];
    routes[app].push(
      folder.split("/").filter((part) => part && !part.startsWith("("))
    );
  }
  return routes;
}

const matches = (segments, template, isValue) =>
  template.length === segments.length &&
  template.every((part, index) =>
    isValue(part) ? segments[index] !== "" : part === segments[index]
  );

export function apiTemplates(openapi) {
  return Object.keys(openapi.paths)
    .map((path) => path.replace(PREFIX, "").split("/"))
    .filter((segments) => segments.length > 1);
}

/**
 * How many literals in `source` are the address of an API route. `pages` are
 * the app's own addresses: outside `src/lib/`, a link to one is not counted.
 */
export function countApiPaths(source, templates, pages = []) {
  let count = 0;
  for (const match of source.replace(COMMENTS, "").matchAll(LITERAL)) {
    const path = match[2]
      .replace(INTERPOLATION, "*")
      .replace(QUERY, "")
      .replace(GLUED_TAIL, "");
    if (!PREFIX.test(path)) continue;
    const segments = path.replace(PREFIX, "").split("/");
    const known = templates.some((template) =>
      matches(segments, template, (part) => PARAM.test(part))
    );
    const ownPage = pages.some((page) =>
      matches(segments, page, (part) => part.startsWith("["))
    );
    if (known && !ownPage) count += 1;
  }
  return count;
}

function countPerApp() {
  const templates = apiTemplates(
    JSON.parse(
      readFileSync(join(root, "apps/api/fastapi/openapi.json"), "utf8")
    )
  );
  const counts = {};
  const files = execFileSync("git", ["ls-files", "apps/web"], {
    cwd: root,
    encoding: "utf8",
  }).split("\n");
  const pages = pageRoutes(files);
  for (const file of files) {
    const app = SOURCE.exec(file)?.[1];
    if (!app) continue;
    const found = countApiPaths(
      readFileSync(join(root, file), "utf8"),
      templates,
      LIBRARY_FILE.test(file) ? [] : pages[app]
    );
    if (found > 0) counts[app] = (counts[app] ?? 0) + found;
  }
  return counts;
}

test("finds typed addresses and leaves other strings alone", () => {
  const templates = apiTemplates({
    paths: {
      "/api/v1/opslog/org/logs": {},
      "/api/v1/opslog/org/logs/{log_id}/entries": {},
    },
  });
  const source = [
    'get("/opslog/org/logs", schema);',
    "get(`/opslog/org/logs§{query}`);",
    "get(`/opslog/org/logs/§{safeId(id)}/entries?§{q.toString()}`);",
    "fetch(`§{base}/api/v1/opslog/org/logs`);",
    "// get(`/opslog/org/logs`)",
    "/** Reads `/opslog/org/logs`. */",
    'redirect("/opslog/org");',
    "href={`/§{org}/log/entries`}",
    'action="/api/org/gaa/log-entry"',
  ]
    .join("\n")
    .replaceAll("§", "$");
  assert.equal(countApiPaths(source, templates), 4);
  assert.equal(
    countApiPaths(
      "fetch(`§{base}§{prefix}/opslog/org/logs`)".replaceAll("§", "$"),
      templates
    ),
    1
  );
});

test("a link to the app's own page is not an API address", () => {
  const templates = apiTemplates({
    paths: { "/api/v1/organisations/{organisation_id}": {} },
  });
  const pages = pageRoutes([
    "apps/web/admin/src/app/(console)/organisations/[id]/page.tsx",
  ]);
  const link = "href={`/organisations/§{id}`}".replaceAll("§", "$");
  assert.equal(countApiPaths(link, templates, pages.admin), 0);
  assert.equal(countApiPaths(link, templates), 1);
});

test("no app types more API addresses by hand than the snapshot", () => {
  const actual = countPerApp();
  const over = Object.keys(actual)
    .filter((app) => actual[app] > (BASELINE[app] ?? 0))
    .map((app) => `${app}: ${actual[app]} > ${BASELINE[app] ?? 0}`);
  assert.deepEqual(
    over,
    [],
    "Call the API through @barrelsgd/api-client (requestApiClient from @barrelsgd/auth/server on the server) instead of typing its address."
  );
  const lowered = Object.keys(BASELINE).filter(
    (app) => (actual[app] ?? 0) < BASELINE[app]
  );
  if (lowered.length > 0)
    console.log(
      `Fewer typed addresses; lower the snapshot: ${lowered.map((app) => `${app} ${BASELINE[app]} -> ${actual[app] ?? 0}`).join(", ")}`
    );
});
