// Which browser-journey apps a pull request needs (#3067, ADR-0081 step 5).
//
// A pull request runs only the `@smoke` journeys of the apps its diff can affect;
// every other event runs every app's whole set. The app mapping is the one the
// image selection uses (`select-images.mjs`: a web app's own files, the shared
// packages it depends on, anything that touches every image), plus the phone
// apps, which that script leaves out because they deploy on their own. A change
// to the API, the lockfile or anything unknown selects every app. Docs-only
// diffs select none. Errors select every app (fail open).
//
// Usage: node scripts/ci/select-journeys.mjs < changed-paths.txt
//   Writes `apps=<comma list>` and `smoke=<true|false>` to $GITHUB_OUTPUT (and
//   stdout when that is unset). Env: EVENT_NAME (`pull_request` narrows).

import { appendFileSync, readFileSync } from "node:fs";

import {
  dependentsOf,
  selectImages,
  workspaceGraph,
} from "./select-images.mjs";

// One entry per app that has a Playwright suite wired into e2e.yml.
export const JOURNEYS = [
  { id: "auth", path: "apps/web/auth" },
  { id: "bookings", path: "apps/web/bookings" },
  { id: "cap", path: "apps/web/cap" },
  { id: "gaa-admin", path: "apps/web/gaa-admin" },
  { id: "gms", path: "apps/web/gms" },
  { id: "printix", path: "apps/pwa/printix" },
  { id: "salesbus", path: "apps/pwa/salesbus" },
];

const PACKAGE_PATH = /^(packages\/[^/]+)\//u;
const all = () => JOURNEYS.map((journey) => journey.id);

export const DOCS_ONLY =
  /^(docs\/|\.devcontainer\/|\.vscode\/|\.agents\/|\.claude\/|\.codex\/)|\.md$/u;

export function selectJourneys(paths) {
  if (paths.length === 0) return [];
  const everything = all();
  const relevant = paths.filter((path) => !DOCS_ONLY.test(path));
  if (relevant.length === 0) return [];
  const chosen = new Set();
  const images = selectImages(relevant);
  // The API (or an unknown path, which selects every image) can break any journey.
  if (images.api) return everything;
  const webPaths = new Set(images.web.map((image) => image.path));
  for (const journey of JOURNEYS) {
    if (webPaths.has(journey.path)) chosen.add(journey.id);
    if (relevant.some((path) => path.startsWith(`${journey.path}/`)))
      chosen.add(journey.id);
  }
  // The phone apps are not images, so the image selection never names them: a
  // changed workspace package selects every phone app that depends on it, directly
  // or through another package (the same graph the web apps use).
  const graph = workspaceGraph();
  for (const path of relevant) {
    const dir = PACKAGE_PATH.exec(path)?.[1];
    if (!dir) continue;
    const dependents = dependentsOf(dir, graph);
    for (const journey of JOURNEYS)
      if (journey.path.startsWith("apps/pwa/") && dependents.has(journey.path))
        chosen.add(journey.id);
  }
  return JOURNEYS.filter((journey) => chosen.has(journey.id)).map(
    (journey) => journey.id
  );
}

export function plan(paths, eventName) {
  const smoke = eventName === "pull_request";
  if (!smoke) return { apps: all(), smoke };
  // An empty or missing file list is a failed lookup, never "nothing changed": a
  // pull request always changes a file.
  if (paths.length === 0) return { apps: all(), smoke };
  try {
    return { apps: selectJourneys(paths), smoke };
  } catch (error) {
    console.error(`select-journeys: ${error.message}; running every app`);
    return { apps: all(), smoke };
  }
}

function main() {
  const paths = readFileSync(0, "utf8").split("\n").filter(Boolean);
  const { apps, smoke } = plan(paths, process.env.EVENT_NAME ?? "");
  const lines = `apps=${apps.join(",")}\nsmoke=${smoke}\n`;
  process.stdout.write(lines);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, lines);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
