// Which API test files a pull request into dev needs (the merge queue always
// runs the whole suite, so a miss here is caught there, never on dev).
//
// Narrowing is deliberately conservative: only a diff made of API domain
// sources (apps/api/fastapi/src/<domain>/), API tests inside a test directory
// or flat test file, and Markdown narrows. Any other path (shared top-level
// modules, conftest, factories, migrations, manifests, web code, scripts,
// workflows) returns null, which means "run everything". Domains are followed
// through `src.<domain>` imports, so a change reaches every domain whose
// source imports it, transitively, and every test that imports a changed or
// reached domain.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const API = "apps/api/fastapi/";
const SRC_PATH = /^apps\/api\/fastapi\/src\/([^/]+)\/.+\.py$/u;
const TEST_DIR_PATH = /^apps\/api\/fastapi\/tests\/([^/]+)\/.+$/u;
const TEST_FLAT_PATH = /^apps\/api\/fastapi\/tests\/(test_[^/]+\.py)$/u;
const TEST_FILE = /^test_.+\.py$/u;
const MARKDOWN = /\.md$/u;
const IMPORT = /^\s*(?:from|import)\s+src\.([A-Za-z_][A-Za-z0-9_]*)/gmu;
// The target list reaches a shell, so only plain repository paths pass.
const SAFE_TARGET = /^tests\/[A-Za-z0-9_][A-Za-z0-9_./-]*$/u;
// Changes that make the fuzz suite (whole-app Schemathesis) or the migration
// smoke steps worth running on a pull request that otherwise narrows.
const FUZZ_PATH =
  /^apps\/api\/fastapi\/(?:alembic\/|openapi\.json$|src\/(?:.+\/)?(?:routers?|routes|schemas?)(?:\/|\.py$))/u;
// Modules that wire or inspect the whole app: a test importing one of them
// is cross-cutting and always runs.
const APP_WIDE = new Set([
  "main",
  "domains",
  "domain_manifest",
  "model_registry",
  "module_layers",
]);

const pyFiles = (dir) => {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__pycache__") found.push(...pyFiles(path));
    } else if (entry.name.endsWith(".py")) {
      found.push(path);
    }
  }
  return found;
};

const importsOf = (file) =>
  new Set(
    [...readFileSync(file, "utf8").matchAll(IMPORT)].map((match) => match[1])
  );

/** Domain name -> set of src.<name> modules its sources import. */
function domainGraph(srcDir, domains) {
  const graph = new Map();
  for (const domain of domains) {
    const imported = new Set();
    for (const file of pyFiles(join(srcDir, domain)))
      for (const name of importsOf(file))
        if (name !== domain) imported.add(name);
    graph.set(domain, imported);
  }
  return graph;
}

function reached(changed, graph) {
  const result = new Set(changed);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [domain, imported] of graph) {
      if (result.has(domain)) continue;
      for (const name of imported) {
        if (result.has(name)) {
          result.add(domain);
          grew = true;
          break;
        }
      }
    }
  }
  return result;
}

/** Sorts changed paths into domains and direct test targets, or a reason for a full run. */
function classifyPaths(paths) {
  const changedDomains = new Set();
  const directTargets = new Set();
  let touchedApi = false;
  for (const path of paths) {
    const src = SRC_PATH.exec(path);
    const testDir = TEST_DIR_PATH.exec(path);
    const testFlat = TEST_FLAT_PATH.exec(path);
    if (src) {
      changedDomains.add(src[1]);
    } else if (testDir && !testDir[1].startsWith("__")) {
      directTargets.add(`tests/${testDir[1]}`);
    } else if (testFlat) {
      directTargets.add(`tests/${testFlat[1]}`);
    } else if (!MARKDOWN.test(path)) {
      return { reason: `${path} selects every API test` };
    }
    if (src || testDir || testFlat) touchedApi = true;
  }
  if (!touchedApi) return { reason: "no API source or test changed" };
  return { changedDomains, directTargets };
}

/** Adds the test files that reach an affected domain to `targets`; records `covered`. */
function scanTests({ testsDir, domains, affected, targets, covered }) {
  const consider = (target, file, flat) => {
    const used = importsOf(file);
    const touchesAffected = [...used].some((name) => affected.has(name));
    // Flat files are where the app-wide and source-scanning guards live.
    const guard =
      flat &&
      ([...used].some((name) => APP_WIDE.has(name)) ||
        ![...used].some((name) => domains.includes(name)));
    if (touchesAffected || guard) targets.add(target);
    for (const name of used) if (affected.has(name)) covered.add(name);
  };
  for (const entry of readdirSync(testsDir, { withFileTypes: true })) {
    const rel = `tests/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === "__pycache__" || entry.name.startsWith("__")) continue;
      if (affected.has(entry.name)) targets.add(rel);
      for (const file of pyFiles(join(testsDir, entry.name)))
        consider(rel, file, false);
    } else if (
      TEST_FILE.test(entry.name) &&
      !entry.name.startsWith("test_api_fuzz")
    ) {
      if ([...affected].some((name) => entry.name.startsWith(`test_${name}`)))
        targets.add(rel);
      consider(rel, join(testsDir, entry.name), true);
    }
  }
}

// A selection holding more than this share of the suite's test files runs in
// the single "selected" leg and outlasts the 20 minute job limit (#3915), so
// it falls back to the full eight-shard run instead.
export const MAX_SELECTED_SHARE = 0.4;

const countTests = (path) =>
  statSync(path).isDirectory()
    ? pyFiles(path).filter((file) => TEST_FILE.test(file.split("/").pop()))
        .length
    : 1;

/** Share of the suite's test files (fuzz entry excluded) the targets cover. */
function selectedShare(list, apiRoot) {
  const testsDir = join(apiRoot, "tests");
  let total = 0;
  for (const entry of readdirSync(testsDir, { withFileTypes: true })) {
    if (entry.name.startsWith("__") || entry.name.startsWith("test_api_fuzz"))
      continue;
    if (entry.isDirectory() || TEST_FILE.test(entry.name))
      total += countTests(join(testsDir, entry.name));
  }
  let chosen = 0;
  for (const target of list) chosen += countTests(join(apiRoot, target));
  return total === 0 ? 1 : chosen / total;
}

/** The reason the target list cannot be trusted, or "" when it can. */
function targetListProblem(list, apiRoot) {
  if (list.length === 0 || !list.every((target) => SAFE_TARGET.test(target)))
    return "no safe target list";
  for (const target of list)
    if (!statSync(join(apiRoot, target), { throwIfNoEntry: false }))
      return `${target} missing`;
  return "";
}

/**
 * Pytest targets (relative to apps/api/fastapi) for the changed paths, or
 * null when the whole suite must run. `fuzz` says whether the fuzz entry and
 * migration smoke steps should run as well.
 */
export function selectApiTests(
  paths,
  { root, maxShare = MAX_SELECTED_SHARE } = {}
) {
  const base = root ?? fileURLToPath(new URL("../../", import.meta.url));
  const apiRoot = join(base, API);
  const srcDir = join(apiRoot, "src");
  const testsDir = join(apiRoot, "tests");
  const full = (reason) => ({ targets: null, fuzz: true, reason });
  if (!(existsSync(srcDir) && existsSync(testsDir)))
    return full("API tree unavailable");

  const classified = classifyPaths(paths);
  if (classified.reason) return full(classified.reason);
  const { changedDomains, directTargets } = classified;

  const domains = readdirSync(srcDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "__pycache__")
    .map((entry) => entry.name);
  for (const domain of changedDomains)
    if (!domains.includes(domain)) return full(`unknown domain ${domain}`);

  const affected = reached(changedDomains, domainGraph(srcDir, domains));
  const targets = new Set(directTargets);
  const covered = new Set();
  scanTests({ testsDir, domains, affected, targets, covered });
  // test_api_fuzz* is the fuzz entry (deselected without -m fuzz), never a target.
  // A changed domain no test reaches means the map cannot vouch for it.
  for (const domain of changedDomains)
    if (!(covered.has(domain) || targets.has(`tests/${domain}`)))
      return full(`no test targets domain ${domain}`);

  const list = [...targets].sort();
  const problem = targetListProblem(list, apiRoot);
  if (problem) return full(problem);
  const share = selectedShare(list, apiRoot);
  if (share > maxShare)
    return full(
      `${list.length} targets cover ${Math.round(share * 100)}% of the suite; sharded run instead`
    );
  return {
    targets: list,
    fuzz: paths.some((path) => FUZZ_PATH.test(path)),
    reason: `${changedDomains.size} changed domain(s), ${affected.size} reached`,
  };
}
