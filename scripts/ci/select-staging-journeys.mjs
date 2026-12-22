// Whether a pull request can break a staging journey (#4367).
//
// .github/workflows/e2e.yml runs tests/staging against a stack built from source
// (scripts/testing/staging-local.sh) on a pull request into dev, in a job that is
// not a required check. This says when that job starts. It builds on the existing
// selection and adds no path map of its own:
//   - the journeys' own files (the specs, the kit, the script, the workflow) start it;
//   - select-checks.mjs says whether any browser journey can be affected;
//   - select-images.mjs names the apps and the API a diff reaches, and the
//     workspace graph of select-journeys.mjs adds the games app, which is not an image.
// Documentation alone never starts it; an error, an unlistable diff and the
// `ci:full` label always do (fail open, like the neighbouring jobs).
//
// Usage in a workflow step (reads the pull request event, writes `staging=<bool>`):
//   node scripts/ci/select-staging-journeys.mjs

import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { changedPaths } from "./changed-paths.mjs";
import { selectChecks } from "./select-checks.mjs";
import {
  dependentsOf,
  selectImages,
  workspaceGraph,
} from "./select-images.mjs";
import { DOCS_ONLY } from "./select-journeys.mjs";

// The apps scripts/testing/staging-local.sh builds and serves.
export const STAGING_APP_PATHS = [
  "apps/web/account",
  "apps/web/auth",
  "apps/web/bookings",
  "apps/web/cap",
  "apps/web/gaa-admin",
  "apps/web/games",
  "apps/web/gms",
];

// What the journeys are made of: a change here can break one by itself.
const JOURNEY_FILES =
  /^(tests\/staging\/|tests\/kit\/|scripts\/testing\/staging-local\.sh$|\.github\/workflows\/e2e\.yml$)/u;
const PACKAGE_PATH = /^(packages\/[^/]+)\//u;

/** True when a diff (a list of changed paths) can break a staging journey. */
export function needsStagingJourneys(paths, labels = []) {
  if (!Array.isArray(paths) || paths.length === 0) return true;
  if (labels.includes("ci:full")) return true;
  if (paths.some((path) => JOURNEY_FILES.test(path))) return true;
  const relevant = paths.filter((path) => !DOCS_ONLY.test(path));
  if (relevant.length === 0) return false;
  // `baseRef: "dev", rollout: "on"` is the narrowing select-checks applies to a
  // pull request into dev, whatever CI_PATH_SELECTION says for the other jobs.
  const checks = selectChecks(relevant, {
    baseRef: "dev",
    labels,
    rollout: "on",
  });
  if (!checks.journeys) return false;
  const images = selectImages(relevant);
  if (images.api) return true;
  const named = new Set(images.web.map((image) => image.path));
  if (STAGING_APP_PATHS.some((app) => named.has(app))) return true;
  // The games app is not an image: its own files, and the packages it depends on.
  const graph = workspaceGraph();
  return relevant.some((path) => {
    if (path.startsWith("apps/web/games/")) return true;
    const dir = PACKAGE_PATH.exec(path)?.[1];
    return Boolean(dir && dependentsOf(dir, graph).has("apps/web/games"));
  });
}

/**
 * The job's decision for an event. Only a pull request into dev is narrowed; any
 * error selects the job.
 */
export function stagingDecision(
  event,
  eventName,
  listPaths = (value) => changedPaths(value)
) {
  try {
    const pr = event?.pull_request;
    if (eventName !== "pull_request" || pr?.base?.ref !== "dev") return true;
    const labels = (pr.labels ?? []).map((label) => label.name);
    return needsStagingJourneys(listPaths(event), labels);
  } catch {
    return true;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output } = process.env;
  let event;
  try {
    event = JSON.parse(readFileSync(eventPath, "utf8"));
  } catch {
    event = undefined;
  }
  const staging = stagingDecision(event, process.env.GITHUB_EVENT_NAME);
  console.log(`Staging journeys: ${staging ? "needed" : "not needed"}`);
  const line = `staging=${staging}\n`;
  if (output) appendFileSync(output, line);
  else process.stdout.write(line);
}
