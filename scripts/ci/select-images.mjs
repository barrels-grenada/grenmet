const deferredPath = /^(surface|wis2box|geonetcast|wxwatch|gms-ingest)\//u;
const workspaceManifest = /^(apps\/[^/]+\/[^/]+\/package\.json)$/u;
const rootMarkdown = /^[^/]+\.md$/u;
const WHITESPACE = /\s+/u;
const COPY_OR_ADD = /^(COPY|ADD)$/iu;
const ADD_ONLY = /^ADD$/iu;
const PACKAGE_SOURCE = /^(?:\/app\/)?(packages\/[^/\s]+)(?:\/|$)/u;
const PACKAGE_PATH = /^(packages\/[^/]+)\//u;
const nonImagePath =
  /^(docs\/|\.devcontainer\/|\.vscode\/|\.agents\/|\.claude\/|\.codex\/)/u;

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedPaths } from "./changed-paths.mjs";
import { promotionVerified } from "./promotion-verified.mjs";
import { queueVerified } from "./queue-verified.mjs";
import {
  pagesSites,
  releaseScope,
  weatherImages,
  webApps,
  webImages,
} from "./release-scope.mjs";
import { selectApiTests } from "./select-api-tests.mjs";
import {
  narrowJobs,
  runWebChecks,
  selectChecks,
  webReadsPath,
  writeShadowRecord,
} from "./select-checks.mjs";

// Matrix legs of the API test job: eight file slices plus the fuzz entry, or
// (a narrowed pull request) shard 1 running the selected paths and, when the
// diff can change routes or schema, the fuzz entry.
export function apiMatrix(targets, fuzz) {
  const slices = Array.from({ length: 8 }, (_, i) => ({
    id: `shard-${i + 1}`,
    name: `shard ${i + 1}/8`,
    pytest: `-m 'not fuzz' --shard ${i + 1}/8`,
  }));
  const fuzzLeg = { id: "fuzz", name: "fuzz", pytest: "-m fuzz" };
  if (!targets) return [...slices, fuzzLeg];
  return [
    { id: "shard-1", name: "shard 1/8 (selected)", pytest: "-m 'not fuzz'" },
    ...(fuzz ? [fuzzLeg] : []),
  ];
}

export { changedPaths } from "./changed-paths.mjs";
export { weatherImages, webImages } from "./release-scope.mjs";

// Unknown inputs invalidate every image. A shared package invalidates the web
// images whose app depends on it, directly or through another workspace
// package (the pnpm workspace graph below). Dockerfiles copy exactly that
// dependency closure, so nothing outside it enters an image.
const allImages = releaseScope;
const noImages = { web: [], weather: [], api: false };

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const dependencyFields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

// Workspace packages keyed by directory, with the workspace packages each one
// declares. Read from the package.json files in the checkout.
export function workspaceGraph(root = repoRoot) {
  const packages = new Map();
  for (const parent of ["packages", "apps/web", "apps/pwa"]) {
    const base = join(root, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const manifest = join(base, entry.name, "package.json");
      if (!(entry.isDirectory() && existsSync(manifest))) continue;
      packages.set(`${parent}/${entry.name}`, {
        ...JSON.parse(readFileSync(manifest, "utf8")),
      });
    }
  }
  const names = new Map(
    [...packages].map(([dir, manifest]) => [manifest.name, dir])
  );
  const dependencies = new Map();
  for (const [dir, manifest] of packages)
    dependencies.set(
      dir,
      new Set(
        dependencyFields
          .flatMap((field) => Object.keys(manifest[field] ?? {}))
          .map((name) => names.get(name))
          .filter(Boolean)
      )
    );
  return { dependencies, dirs: [...packages.keys()] };
}

// Every workspace directory that depends on `dir`, directly or indirectly.
export function dependentsOf(dir, graph) {
  const found = new Set();
  const queue = [dir];
  while (queue.length) {
    const current = queue.pop();
    for (const [candidate, deps] of graph.dependencies)
      if (deps.has(current) && !found.has(candidate)) {
        found.add(candidate);
        queue.push(candidate);
      }
  }
  return found;
}

// Packages whose sources an image's Dockerfile copies (`COPY packages/x/ ...`).
// Some enter only through the Dockerfile (cms builds cms-migrations without
// declaring it), so the Dockerfile is read as well as package.json. A missing
// Dockerfile means unknown inputs: null selects the image for every package.
export function dockerfilePackages(image, root = repoRoot) {
  const file = join(root, image.path, "Dockerfile");
  if (!existsSync(file)) return null;
  const copied = new Set();
  // Joined continuation lines, so a multi-line COPY is read as one instruction.
  const lines = readFileSync(file, "utf8")
    .replace(/\\\r?\n/gu, " ")
    .split("\n");
  for (const line of lines) {
    const parts = line.trim().split(WHITESPACE);
    if (!(COPY_OR_ADD.test(parts[0] ?? "") && line.includes("packages")))
      continue;
    const flags = parts.slice(1).filter((part) => part.startsWith("--"));
    const sources = parts
      .slice(1)
      .filter((part) => !part.startsWith("--"))
      .slice(0, -1);
    const fromStage = flags.some((flag) => flag.startsWith("--from="));
    for (const source of sources) {
      if (!source.includes("packages")) continue;
      const match = PACKAGE_SOURCE.exec(source);
      if (!match || ADD_ONLY.test(parts[0])) return null;
      // A bare manifest from the build context only feeds the install layer.
      if (!fromStage && source === `${match[1]}/package.json`) continue;
      copied.add(match[1]);
    }
  }
  return copied;
}

let cachedGraph;
function packageImages(path) {
  const match = PACKAGE_PATH.exec(path);
  if (!match) return null;
  cachedGraph ??= workspaceGraph();
  // A manifest change alters the install layer every image shares.
  if (path === `${match[1]}/package.json`) return webImages;
  if (!cachedGraph.dirs.includes(match[1])) return webImages;
  const dependents = dependentsOf(match[1], cachedGraph);
  return webImages.filter((image) => {
    if (dependents.has(image.path)) return true;
    const copied = dockerfilePackages(image);
    return !copied || copied.has(match[1]);
  });
}
// The Pages site whose own directory holds the path.
const pagesSite = (path) =>
  pagesSites.find((site) => path.startsWith(`${site.path}/`));

// Whether a path can change a Pages site's tests. No image tells us that any more, so:
// its own files, the shared packages it depends on, and every path that reaches all
// images (lockfile, manifests, unknown inputs).
function reachesSite(site, path) {
  if (path.startsWith(`${site.path}/`)) return true;
  const shared = PACKAGE_PATH.exec(path);
  cachedGraph ??= workspaceGraph();
  if (
    shared &&
    path !== `${shared[1]}/package.json` &&
    cachedGraph.dirs.includes(shared[1])
  )
    return dependentsOf(shared[1], cachedGraph).has(site.path);
  return imagesForPath(path).web.length === webImages.length;
}

function imagesForPath(path) {
  // Python workspace metadata is copied by both API and collector builds.
  // Check it before narrowing a path to its owning application.
  if (path === "pyproject.toml" || path.endsWith("/pyproject.toml"))
    return allImages;
  if (nonImagePath.test(path) || rootMarkdown.test(path)) return noImages;
  if (deferredPath.test(path)) return noImages;
  if (workspaceManifest.test(path)) return { ...noImages, web: webImages };
  const shared = packageImages(path);
  if (shared) return { ...noImages, web: shared };
  // Elections, Babydoll, Commit, the GAA corporate site, the phone apps under
  // apps/pwa and the sites that moved to Pages (Docs, Signal, MBIA) deploy
  // independently. Their manifests still affect Docker installation layers
  // above, but their source does not enter them.
  if (
    path.startsWith("apps/web/elections/") ||
    path.startsWith("apps/web/babydoll/") ||
    path.startsWith("apps/web/commit/") ||
    path.startsWith("apps/web/gaa/") ||
    path.startsWith("apps/pwa/") ||
    path.startsWith("apps/web/barrels/") ||
    pagesSite(path)
  )
    return noImages;
  if (path.startsWith("apps/api/fastapi/")) return { ...noImages, api: true };
  const web = webImages.filter((image) => path.startsWith(`${image.path}/`));
  return web.length ? { ...noImages, web } : allImages;
}
export function selectImages(paths, mode = "affected") {
  if (mode === "deployment") return noImages;
  if (mode !== "affected") return allImages;
  const selections = paths.map(imagesForPath);
  return {
    web: webImages.filter((image) =>
      selections.some((selection) => selection.web.includes(image))
    ),
    weather: weatherImages.filter((image) =>
      selections.some((selection) => selection.weather.includes(image))
    ),
    api: selections.some((selection) => selection.api),
  };
}

// SURFACE (vendored Django app) is deferred from releases but has its own CI
// job, .github/workflows/ci-surface.yml. Its image is built from surface/api
// only, so only SURFACE paths and that workflow can change the result. Unlike
// the image checks, promotion ("full") runs use the diff too: nothing outside
// these paths enters the SURFACE image.
const surfacePath = /^(surface\/|\.github\/workflows\/ci-surface\.yml$)/u;
export function selectSurface(paths, mode = "affected") {
  if (mode === "deployment") return false;
  return paths.some((path) => surfacePath.test(path));
}

// Web apps whose Vitest coverage floors CI enforces (scripts/guardrails/
// coverage-baseline.json). gaa-admin is the slowest: 7 min 33 s of tests in a
// CI job of 8 min 32 s on 22 Dec 2026, against the job's 20-minute timeout
// (docs/testing.md, Coverage floors).
export const coverageApps = [
  "admin",
  "auth",
  "bookings",
  "cap",
  "events",
  "gms",
  // The app key of apps/web/gaa-admin (release-scope.mjs).
  "gmsadmin",
  "gmsdash",
  "mbia",
  "signal",
];

// Coverage apps by image scope: "affected" gives the apps the paths touch, "full"
// all of them. narrowCoverage decides which runs use which (see below).
export function selectCoverage(paths, mode = "affected") {
  const images = selectImages(paths, mode).web;
  const selected = (app) => {
    if (app.hosting !== "pages") return images.includes(app);
    if (mode === "deployment") return false;
    return mode !== "affected" || paths.some((path) => reachesSite(app, path));
  };
  return webApps.filter(
    (app) => coverageApps.includes(app.app) && selected(app)
  );
}

// One vitest run per coverage app (#3267): web-coverage is the only job that
// runs these apps (the `tests` job in ci-web.yml excludes them), so the matrix
// must never be narrower than the web suite selection. Everything but a pull
// request into dev runs every coverage app (dev pushes included). On such a
// pull request the apps follow the image selection, except when the web suite
// is selected for a reason images do not model: web tests read API sources and
// the committed contract, ports.md, or the diff has a path no web image or Pages site owns.
// Then every coverage app runs. No web suite selected: none.
const apiReadsDocs = (path) =>
  webReadsPath.test(path) ||
  path.startsWith("packages/api-client/") ||
  path === "docs/ports.md";
export function narrowCoverage(coverage, jobs, paths = [], pullRequest = true) {
  if (!jobs.webtests) return [];
  const all = selectCoverage([], "full");
  if (!pullRequest) return all;
  const widen = paths.some(
    (path) =>
      apiReadsDocs(path) ||
      (selectImages([path]).web.length === 0 &&
        !(pagesSite(path) || nonCodePath(path)))
  );
  return widen ? all : coverage;
}

// Job scope: which test suites a diff needs, beside the image checks above.
// Only documentation and agent/editor configuration skip suites. The API and
// web suites read each other's files (API tests read packages/gms and web
// route folders; gaa-admin tests read CAP and wxproducts sources), so a code
// change runs both. Promotion ("full") and deployment runs keep every suite.
// tests/test_reserved_names.py reads docs/ports.md, so it is code here.
const testedDocs = new Set(["docs/ports.md"]);
const nonCodePath = (path) =>
  !testedDocs.has(path) && (nonImagePath.test(path) || rootMarkdown.test(path));
const surfaceOnlyPath = (path) => path.startsWith("surface/");
const apiPythonPath = (path) =>
  path.startsWith("apps/api/fastapi/") &&
  path !== "apps/api/fastapi/openapi.json";
const webPath = (path) =>
  path.startsWith("apps/web/") ||
  path.startsWith("apps/pwa/") ||
  path.startsWith("packages/") ||
  path === "pnpm-lock.yaml" ||
  path === "pnpm-workspace.yaml";
const collectorPath =
  /^(scripts\/(scrapy-wxwatch|sutron-collector|gnc-collector|gms-ingest)\/|scripts\/verification\/collectors\.sh$|(.*\/)?pyproject\.toml$|uv\.lock$)/u;

export function selectJobs(paths, mode = "affected") {
  const all = { python: true, collectors: true, webtests: true, storage: true };
  if (mode !== "affected") return all;
  const code = paths.some(
    (path) => !(nonCodePath(path) || surfaceOnlyPath(path))
  );
  // Collector packages are standalone uv projects: only their own sources,
  // the shared Python manifests or an unrecognised path select them.
  const collectors = paths.some(
    (path) =>
      collectorPath.test(path) ||
      !(
        nonCodePath(path) ||
        surfaceOnlyPath(path) ||
        apiPythonPath(path) ||
        webPath(path)
      )
  );
  return { python: code, collectors, webtests: code, storage: code };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Standalone CI entry point; never reads application secrets.
  const {
    IMAGE_BUILD_MODE: requestedMode = "full",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_OUTPUT: output,
    GITHUB_REPOSITORY: repository,
  } = process.env;
  // Promotion PRs (into staging or main) reuse dev's results when their tree
  // passed every required check on dev (scripts/ci/promotion-verified.mjs);
  // otherwise they run everything, like any other full run.
  let verified = false;
  if (requestedMode === "promotion") {
    const run = (command) => (args) =>
      execFileSync(command, args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    const result = promotionVerified({
      git: run("git"),
      gh: run("gh"),
      repository,
    });
    verified = result.verified;
    console.log(
      verified
        ? `Reusing dev checks: ${result.reason}.`
        : `Running every check: ${result.reason}`
    );
  }
  // A dev push whose commit the merge queue already tested reuses that result
  // (scripts/ci/queue-verified.mjs, #3286). No-op until the queue is on.
  if (
    requestedMode === "affected" &&
    process.env.GITHUB_EVENT_NAME === "push" &&
    process.env.GITHUB_REF === "refs/heads/dev"
  ) {
    const result = queueVerified({
      git: (args) =>
        execFileSync("git", args, {
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        }),
      gh: (args) =>
        execFileSync("gh", args, {
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        }),
      repository,
      sha: process.env.GITHUB_SHA,
    });
    verified = result.verified;
    console.log(
      verified
        ? `Reusing the merge queue's checks: ${result.reason}.`
        : `Running every check: ${result.reason}`
    );
  }
  const mode = requestedMode === "promotion" ? "full" : requestedMode;
  appendFileSync(output, `verified=${JSON.stringify(verified)}\n`);
  if (verified) {
    for (const [key, value] of Object.entries(noImages))
      appendFileSync(output, `${key}=${JSON.stringify(value)}\n`);
    appendFileSync(output, "surface=false\n");
    for (const key of Object.keys(selectJobs([], "full")))
      appendFileSync(output, `${key}=false\n`);
    appendFileSync(output, "coverage=[]\nwebchecks=true\n");
    appendFileSync(
      output,
      `api_targets=[]\napi_matrix=${JSON.stringify(apiMatrix("", true))}\napi_full_matrix=${JSON.stringify(apiMatrix("", true))}\n`
    );
    process.exit(0);
  }
  let selection;
  let coverage;
  let surface;
  let jobs;
  let webchecks = true;
  // Pytest targets for a pull request into dev that touches only some API
  // domains; empty means the whole suite (the merge queue always does).
  let apiTargets = "";
  let apiFuzz = true;
  try {
    // Deployment builds own their checks; every other mode needs the diff,
    // at least for the SURFACE selection.
    const event =
      mode === "deployment" ? {} : JSON.parse(readFileSync(eventPath, "utf8"));
    const paths = mode === "deployment" ? [] : changedPaths(event);
    selection = selectImages(paths, mode);
    coverage = selectCoverage(paths, mode);
    surface = selectSurface(paths, mode);
    // Pull requests into dev narrow the suites further (select-checks.mjs).
    // Under CI_PATH_SELECTION=shadow (the default) or off this changes nothing
    // and shadow mode records what `on` would skip.
    const rollout = process.env.CI_PATH_SELECTION;
    jobs = narrowJobs(selectJobs(paths, mode), paths, event, mode, rollout);
    // Type Check and Peer Dependencies skip only for a docs-only pull request
    // into dev (#3140); the dev push keeps them, as promotion requires.
    coverage = narrowCoverage(
      coverage,
      jobs,
      paths,
      Boolean(event.pull_request?.base?.ref === "dev")
    );
    if (jobs.python && event.pull_request) {
      const checks = selectChecks(paths, {
        mode,
        baseRef: event.pull_request.base?.ref,
        labels: (event.pull_request.labels ?? []).map((l) => l.name),
        rollout,
      });
      if (!checks.full) {
        const api = selectApiTests(paths);
        console.log(
          `API tests: ${api.targets ? api.reason : `all (${api.reason})`}`
        );
        if (api.targets) {
          apiTargets = api.targets.join(" ");
          apiFuzz = api.fuzz;
        }
      }
    }
    webchecks = runWebChecks(paths, {
      mode,
      baseRef: event.pull_request?.base?.ref,
      labels: (event.pull_request?.labels ?? []).map((l) => l.name),
      rollout,
    });
    writeShadowRecord(
      selectChecks(paths, {
        mode,
        baseRef: event.pull_request?.base?.ref,
        labels: (event.pull_request?.labels ?? []).map((l) => l.name),
        rollout,
      }),
      event
    );
  } catch {
    console.error("Image comparison unavailable; checking every image.");
    selection = selectImages([], "full");
    coverage = selectCoverage([], "full");
    surface = true;
    jobs = selectJobs([], "full");
    webchecks = true;
    apiTargets = "";
    apiFuzz = true;
  }
  appendFileSync(
    output,
    `api_targets=${JSON.stringify(apiTargets ? apiTargets.split(" ") : [])}\napi_matrix=${JSON.stringify(apiMatrix(apiTargets, apiFuzz))}\napi_full_matrix=${JSON.stringify(apiMatrix("", true))}\n`
  );
  appendFileSync(output, `webchecks=${JSON.stringify(webchecks)}\n`);
  for (const [key, value] of Object.entries(selection))
    appendFileSync(output, `${key}=${JSON.stringify(value)}\n`);
  appendFileSync(output, `surface=${JSON.stringify(surface)}\n`);
  for (const [key, value] of Object.entries(jobs))
    appendFileSync(output, `${key}=${JSON.stringify(value)}\n`);
  // Matrix entries for the web coverage job: app name and package directory.
  const coverageMatrix = coverage.map(({ app, path }) => ({ app, path }));
  appendFileSync(output, `coverage=${JSON.stringify(coverageMatrix)}\n`);
}
