// Which static apps a pull request previews on Cloudflare Pages, and the
// comment that reports it (#2760, slice 2). Pure functions plus a small CLI.
import { routeOfPage } from "../ui-smoke/plan.mjs";

export const COMMENT_MARKER = "<!-- pages-preview -->";

// Static-export apps whose preview needs no API secrets. `project` is the
// existing Pages project (a deploy with --branch pr-<n> is never production,
// because that project's production branch is main). `subdomain` is the project's
// address on pages.dev: Cloudflare adds a suffix when the plain name is taken, and
// the plain name then belongs to somebody else. `command` builds from the
// repository root; `dir` is the output folder relative to the repository root.
export const PREVIEW_APPS = {
  barrels: {
    project: "barrels",
    subdomain: "barrels-acl",
    command: ["node", "apps/web/barrels/build.mjs"],
    dir: "apps/web/barrels/dist",
  },
  commit: {
    project: "commit",
    subdomain: "commit-5sq",
    command: ["pnpm", "--filter", "@barrelsgd/web-commit", "build"],
    dir: "apps/web/commit/out",
  },
};

// Static apps left out on purpose, with the reason the comment gives.
export const NOT_YET = {
  babydoll: "needs build variables and a project name checked first",
  docs: "builds against the API address, so needs its environment settled",
  elections: "needs build variables and a project name checked first",
  salesbus: "its Pages project is not created yet",
  shopkeeper: "its Pages project is not created yet",
};

export const MAX_ROUTES = 12;

const appFile = /^apps\/web\/([^/]+)\/(.+)$/u;
const barrelsPage = /^((?:[a-z0-9-]+\/)*)index\.html$/u;

// Route for a changed file of an app, or null when it names no page.
export function routeOf(app, relative) {
  if (app === "barrels") {
    const match = barrelsPage.exec(relative);
    return match ? `/${match[1]}` : null;
  }
  return routeOfPage(relative);
}

export function previewUrl(subdomain, prNumber) {
  return `https://pr-${prNumber}.${subdomain}.pages.dev`;
}

export function buildPlan(files, prNumber) {
  const touched = new Map();
  const notYet = new Set();
  for (const file of files) {
    const match = appFile.exec(file);
    if (!match) continue;
    const [, app, relative] = match;
    if (app in NOT_YET) notYet.add(app);
    if (!(app in PREVIEW_APPS)) continue;
    if (!touched.has(app)) touched.set(app, new Set(["/"]));
    const route = routeOf(app, relative);
    if (route) touched.get(app).add(route);
  }
  const apps = [...touched]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([app, routes]) => ({
      app,
      ...PREVIEW_APPS[app],
      branch: `pr-${prNumber}`,
      url: previewUrl(PREVIEW_APPS[app].subdomain, prNumber),
      routes: [...routes].sort().slice(0, MAX_ROUTES),
    }));
  return {
    apps,
    notYet: [...notYet].sort().map((app) => ({ app, reason: NOT_YET[app] })),
  };
}

// outcomes: { deploy, smoke } are job results (success, failure, skipped, ...).
export function commentBody({ plan, outcomes, runUrl, fork = false }) {
  const lines = [COMMENT_MARKER, "### Cloudflare preview"];
  if (fork) {
    lines.push(
      "",
      "Skipped: this pull request comes from a fork, and a fork never receives the Cloudflare token."
    );
    return lines.join("\n");
  }
  if (plan.apps.length === 0) {
    lines.push("", "No previewable static app changed in this pull request.");
  } else if (outcomes.deploy === "success") {
    lines.push("", "| App | Preview | UI smoke |", "| --- | --- | --- |");
    const smoke = {
      success: "passed",
      failure: "failed",
    }[outcomes.smoke] ?? "not run";
    for (const a of plan.apps)
      lines.push(`| ${a.app} | ${a.url} | ${smoke} |`);
    lines.push(
      "",
      "Preview deployments are branch previews (`pr-<number>`); production is untouched."
    );
  } else {
    lines.push(
      "",
      `The preview was not published (deploy: ${outcomes.deploy || "not run"}). Nothing was checked.`
    );
  }
  for (const n of plan.notYet)
    lines.push("", `Not previewed: ${n.app} (${n.reason}).`);
  if (runUrl) lines.push("", `[Workflow run](${runUrl})`);
  return lines.join("\n");
}

// The one pull request whose head is the commit that was built, or "" when
// there is none or more than one (a branch with two pull requests).
export function pickPr(pullRequests, headSha) {
  const matches = (pullRequests ?? []).filter((p) => p?.head?.sha === headSha);
  return matches.length === 1 ? String(matches[0].number) : "";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "plan") {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const plan = buildPlan(input.split("\n").filter(Boolean), args[0]);
    process.stdout.write(`${JSON.stringify(plan)}\n`);
  } else if (command === "pick-pr") {
    const [json, sha] = args;
    process.stdout.write(pickPr(JSON.parse(json || "[]"), sha));
  } else if (command === "comment") {
    const { readFileSync } = await import("node:fs");
    const [planFile, deploy, smoke, runUrl, fork] = args;
    const plan = JSON.parse(readFileSync(planFile, "utf8"));
    process.stdout.write(
      `${commentBody({ plan, outcomes: { deploy, smoke }, runUrl, fork: fork === "true" })}\n`
    );
  }
}
