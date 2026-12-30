#!/usr/bin/env node
// Do the Cloudflare Pages sites serve this commit?
//
//   node scripts/ops/public-sites.mjs --sha <full sha> [--env staging|production]
//
// Cloudflare builds each site on its own after a push and can skip a build that
// was due. The staging tests then pass against an old site (29 Dec 2026).
//
// A site is current when its newest finished build is of this commit, or of an
// earlier one and nothing in the site's build watch paths changed since then.
// Cloudflare reports each build to GitHub as a check run and a skipped build as
// nothing, so no Cloudflare key is needed. It cannot see a site that was put back
// to an older build in the Cloudflare dashboard, or an older build repeated there.
// Read-only. Exit 0 only when every site is current.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { GRENMET_REPO } from "../lib/repo.mjs";

const SHA = /^[0-9a-f]{40}$/u;
const CHECK_PREFIX = "Cloudflare Pages: ";
const CHECK_APP = "cloudflare-workers-and-pages";
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
/** How many merges back to look for a site's last build. */
const DEPTH = 25;
/** GitHub's compare answer stops at this many files. */
const MAX_FILES = 300;
const PAGE = 100;

const HEADERS = "scripts/ops/csp-report-headers.mjs";
const ROOT = ["pnpm-lock.yaml", "package.json", "pnpm-workspace.yaml"];
const UI = ["packages/ui/", "packages/tsconfig/", ...ROOT];
const PHONE = [...UI, "packages/pwa-kit/", "packages/api-client/"];
const PACKAGES = ["packages/", HEADERS, ...ROOT];

// The projects and what their builds read: the build watch paths of Cloudflare, plus
// the headers file for Games, which its settings leave out. A path that ends in "/"
// covers the folder. Change this list with the project's settings.
export const SITES = [
  site("barrels-site", "apps/web/barrels/", ["packages/ui/", HEADERS]),
  site("commit-site", "apps/web/commit/", [...UI, HEADERS]),
  site("elections-site", "apps/web/elections/", [...UI, HEADERS]),
  site("babydoll-site", "apps/web/babydoll/", [...UI, HEADERS]),
  site("barrels-gaa", "apps/web/gaa/", [...UI, HEADERS]),
  site("barrels-mbia", "apps/web/mbia/", PACKAGES),
  site("barrels-docs", "apps/web/docs/", PACKAGES),
  site("barrels-signal", "apps/web/signal/", PACKAGES),
  site("barrels-games", "apps/web/games/", [...UI, HEADERS]),
  site("barrels-learn", "apps/web/learn/", [...UI, HEADERS], false),
  site("barrels-salesbus", "apps/pwa/salesbus/", PHONE),
  site("barrels-shopkeeper", "apps/pwa/shopkeeper/", PHONE),
  site("barrels-janitor", "apps/pwa/janitor/", PHONE),
  site("barrels-bus", "apps/pwa/bus/", PHONE),
  site("barrels-park", "apps/pwa/carpark/", PHONE, false),
  site("events-scanner", "apps/pwa/printix/", PHONE, false),
];

/** `live` is false while only the staging project follows this repository. */
function site(name, app, shared, live = true) {
  return { name, live, paths: [app, ...shared] };
}

export function projectsFor(env) {
  return env === "staging"
    ? SITES.map((item) => ({ ...item, project: `${item.name}-staging` }))
    : SITES.filter((item) => item.live).map((item) => ({
        ...item,
        project: item.name,
      }));
}

function watched(paths, file) {
  return paths.some((path) =>
    path.endsWith("/") ? file.startsWith(path) : file === path
  );
}

/** The newest check run of each Pages project on one commit. */
function buildsOn(api, repo, sha) {
  const builds = new Map();
  for (let page = 1; ; page += 1) {
    const batch = api(
      `repos/${repo}/commits/${sha}/check-runs?per_page=${PAGE}&page=${page}`
    ).check_runs;
    for (const run of batch) {
      // Only Cloudflare's own app: any workflow can add a check with this name.
      if (run.app?.slug !== CHECK_APP || !run.name.startsWith(CHECK_PREFIX))
        continue;
      const project = run.name.slice(CHECK_PREFIX.length);
      if ((builds.get(project)?.id ?? -1) < run.id) builds.set(project, run);
    }
    if (batch.length < PAGE) return builds;
  }
}

/** The files changed from `base` to `sha`, or null when the list is cut off. */
function changedFiles(api, repo, base, sha) {
  const files = api(`repos/${repo}/compare/${base}...${sha}`).files;
  if (!Array.isArray(files) || files.length >= MAX_FILES) return null;
  // A moved file counts at both its places.
  return files.flatMap((file) =>
    file.previous_filename
      ? [file.filename, file.previous_filename]
      : [file.filename]
  );
}

/** A build of the commit itself. */
function judgeNew(build) {
  const detail = "build of this commit";
  if (build.status !== "completed") return { state: "building", detail };
  const state = build.conclusion === "success" ? "current" : "failed";
  return { state, detail };
}

/** A finished build of the earlier commit `base`. */
function judgeOld(item, base, files) {
  const at = `last built at ${base.slice(0, 10)}`;
  if (files === null)
    return { state: "stale", detail: `${at}, and too much changed to compare` };
  const changed = files.find((file) => watched(item.paths, file));
  return changed
    ? {
        state: "stale",
        detail: `${at}, before a change to ${changed.replace(CONTROL, "?")}`,
      }
    : { state: "current", detail: `${at}, nothing of it changed since` };
}

/** The states of the `items` that `commit` decides. */
function decidedBy(commit, items, { sha, api, repo }) {
  const builds = buildsOn(api, repo, commit);
  if (commit === sha)
    return items
      .filter((item) => builds.has(item.project))
      .map((item) => ({
        project: item.project,
        ...judgeNew(builds.get(item.project)),
      }));
  // A build that failed was never served, so an older one is.
  const served = items.filter(
    (item) => builds.get(item.project)?.conclusion === "success"
  );
  if (served.length === 0) return [];
  const files = changedFiles(api, repo, commit, sha);
  return served.map((item) => ({
    project: item.project,
    ...judgeOld(item, commit, files),
  }));
}

/**
 * The state of every site for `sha`: `current`, `building`, `failed` or `stale`.
 * `api(path)` answers a GitHub API path as an object. Any error is thrown.
 */
export function siteStates({ sha, env, api, repo = GRENMET_REPO }) {
  const open = new Map(projectsFor(env).map((item) => [item.project, item]));
  const states = [];
  let commit = sha;
  for (let step = 0; step < DEPTH && open.size > 0 && commit; step += 1) {
    for (const state of decidedBy(commit, [...open.values()], {
      sha,
      api,
      repo,
    })) {
      states.push(state);
      open.delete(state.project);
    }
    // The branch moves by merges, so its own history is the first parent.
    commit = api(`repos/${repo}/commits/${commit}`).parents?.[0]?.sha;
  }
  for (const project of open.keys())
    states.push({
      project,
      state: "stale",
      detail: `no finished build in the last ${DEPTH} merges`,
    });
  return states;
}

export function describe(states) {
  const open = states.filter((item) => item.state !== "current");
  if (states.length > 0 && open.length === 0)
    return { ok: true, detail: `${states.length} sites, all current` };
  return {
    ok: false,
    detail: [
      `${open.length} of ${states.length} not on this commit:`,
      ...open.map(
        (item) => `- ${item.project}: ${item.state} (${item.detail})`
      ),
    ].join("\n      "),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      sha: { type: "string" },
      env: { type: "string", default: "staging" },
    },
  });
  try {
    if (!SHA.test(values.sha ?? ""))
      throw new Error("--sha must be a full 40-character commit");
    if (!["staging", "production"].includes(values.env))
      throw new Error("--env must be staging or production");
    const api = (path) =>
      JSON.parse(
        execFileSync("gh", ["api", path], {
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
        })
      );
    const { ok, detail } = describe(
      siteStates({ sha: values.sha, env: values.env, api })
    );
    console.log(`${ok ? "PASS" : "FAIL"}  Public sites on ${values.env}`);
    console.log(`      ${detail}`);
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.log(`FAIL  Public sites could not be checked: ${error.message}`);
    process.exitCode = 1;
  }
}
