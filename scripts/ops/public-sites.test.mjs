import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { describe, projectsFor, SITES, siteStates } from "./public-sites.mjs";

const NEW = "a".repeat(40);
const OLD = "b".repeat(40);
const RE_CHECKS = /commits\/(\w+)\/check-runs.*&page=(\d+)/u;
const RE_COMMIT = /commits\/(\w+)$/u;
const ALL = projectsFor("staging").map((item) => item.project);

const build = (project, over = {}) => ({
  id: 1,
  app: { slug: "cloudflare-workers-and-pages" },
  name: `Cloudflare Pages: ${project}`,
  status: "completed",
  conclusion: "success",
  ...over,
});

/** `builds` maps a commit to its check runs; NEW's first parent is OLD. */
function fakeApi({ builds, files = [] }) {
  return (path) => {
    const checks = RE_CHECKS.exec(path);
    if (checks) {
      const from = (Number(checks[2]) - 1) * 100;
      return {
        check_runs: (builds[checks[1]] ?? []).slice(from, from + 100),
      };
    }
    if (path.includes("/compare/")) return { files };
    const commit = RE_COMMIT.exec(path);
    if (commit) return { parents: commit[1] === NEW ? [{ sha: OLD }] : [] };
    throw new Error(`unexpected ${path}`);
  };
}

const states = (setup, env = "staging") =>
  siteStates({ sha: NEW, env, api: fakeApi(setup) });
const stateOf = (list, project) =>
  list.find((item) => item.project === project)?.state;

test("every site built for the commit is current", () => {
  const list = states({ builds: { [NEW]: ALL.map((name) => build(name)) } });
  assert.equal(list.length, SITES.length);
  assert.equal(describe(list).ok, true);
});

test("a skipped build is stale only where the site's own files changed", () => {
  // 29 Dec 2026: Cloudflare skipped every site and only phone app code changed.
  const list = states({
    builds: { [OLD]: ALL.map((name) => build(name)) },
    files: [{ filename: "packages/pwa-kit/src/lib/back-step.ts" }],
  });
  assert.equal(stateOf(list, "barrels-shopkeeper-staging"), "stale");
  assert.equal(stateOf(list, "barrels-park-staging"), "stale");
  assert.equal(stateOf(list, "barrels-site-staging"), "current");
  assert.equal(stateOf(list, "barrels-gaa-staging"), "current");
  const { ok, detail } = describe(list);
  assert.equal(ok, false);
  assert.ok(detail.includes("packages/pwa-kit/src/lib/back-step.ts"));
});

test("a file moved out of a site makes it stale", () => {
  const list = states({
    builds: { [OLD]: ALL.map((name) => build(name)) },
    files: [
      { filename: "docs/a.md", previous_filename: "apps/web/gaa/src/a.ts" },
    ],
  });
  assert.equal(stateOf(list, "barrels-gaa-staging"), "stale");
  assert.equal(stateOf(list, "barrels-games-staging"), "current");
});

test("a check of the same name from another app does not count", () => {
  const list = states({
    builds: {
      [NEW]: ALL.map((name) =>
        build(name, { app: { slug: "github-actions" } })
      ),
    },
  });
  assert.ok(list.every((item) => item.state === "stale"));
});

test("a file name cannot add a line to the report", () => {
  const list = states({
    builds: { [OLD]: ALL.map((name) => build(name)) },
    files: [{ filename: "packages/ui/a\nPASS  all good" }],
  });
  assert.ok(list.every((item) => !item.detail.includes("\n")));
});

test("a running, a failed and a repeated build are told apart", () => {
  const [first, second, third, ...rest] = ALL;
  const list = states({
    builds: {
      [NEW]: [
        build(first, { status: "in_progress", conclusion: null }),
        build(second, { conclusion: "failure" }),
        build(third, { id: 2 }),
        build(third, { id: 1, conclusion: "failure" }),
        ...rest.map((name) => build(name)),
      ],
    },
  });
  assert.equal(stateOf(list, first), "building");
  assert.equal(stateOf(list, second), "failed");
  assert.equal(stateOf(list, third), "current");
});

test("a failed build of an earlier commit does not count as served", () => {
  const list = states({
    builds: {
      [OLD]: ALL.map((name) => build(name, { conclusion: "failure" })),
    },
  });
  assert.ok(list.every((item) => item.state === "stale"));
});

test("a cut-off file list and a site without any build are stale", () => {
  const files = Array.from({ length: 300 }, () => ({ filename: "docs/a.md" }));
  const [first, ...rest] = ALL;
  const list = states({
    builds: { [OLD]: rest.map((name) => build(name)) },
    files,
  });
  assert.equal(list.length, SITES.length);
  assert.ok(list.every((item) => item.state === "stale"));
  assert.equal(stateOf(list, first), "stale");
});

test("builds are read from every page", () => {
  const noise = Array.from({ length: 100 }, (_, id) => ({ id, name: "ci" }));
  const list = states({
    builds: { [NEW]: [...noise, ...ALL.map((name) => build(name))] },
  });
  assert.equal(describe(list).ok, true);
});

test("production leaves out the sites that are not live, and an empty list fails", () => {
  const names = projectsFor("production").map((item) => item.project);
  assert.ok(names.includes("barrels-mbia"));
  assert.ok(!names.includes("barrels-park"));
  assert.equal(describe([]).ok, false);
});

test("every watched path exists, so a renamed app is noticed", () => {
  const root = join(import.meta.dirname, "../..");
  for (const item of SITES)
    for (const path of item.paths)
      assert.ok(existsSync(join(root, path)), `${item.name}: ${path}`);
});
