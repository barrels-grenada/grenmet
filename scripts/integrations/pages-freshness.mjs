// Is every Cloudflare Pages site on its newest version, and on our list?
//
// Read-only: it only sends GET requests. For each Pages project it compares the
// commit that is live with the branch the project follows, and reports a site
// whose app folder changed more than a day ago without a new build. It also
// reports a project address that no service in the catalogue has. The output
// names products and dates only: the repository and its run logs are public.
//
// Needs CLOUDFLARE_API_TOKEN (Pages Read) and CLOUDFLARE_ACCOUNT_ID, and a
// checkout with the history of main and staging.
// Run: node scripts/integrations/pages-freshness.mjs

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readCatalogue } from "./catalogue.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const API = "https://api.cloudflare.com/client/v4";
const COMMIT = /^[0-9a-f]{7,40}$/u;
const BRANCHES = new Set(["main", "staging"]);
const FOLDER_OF_SERVICE = { park: "carpark" };

/** hostname -> { id, environment } for every address in the catalogue. */
function addresses(catalogue) {
  return new Map(
    catalogue.services.flatMap(({ id, environments }) =>
      ["production", "staging"]
        .filter((environment) => environments[environment].origin)
        .map((environment) => [
          new URL(environments[environment].origin).hostname,
          { environment, id },
        ])
    )
  );
}

/**
 * One line per finding; empty when every site is current. `missedChange(commit,
 * branch, id)` answers whether the app changed on the branch after that commit
 * and more than a day ago, or null when it can't be told.
 */
export function freshnessFindings(projects, catalogue, missedChange) {
  const known = addresses(catalogue);
  return projects.flatMap((project) => {
    const domains = (project.domains ?? []).filter(
      (domain) => !domain.endsWith(".pages.dev")
    );
    if (domains.length === 0) return [];
    const address = domains.find((domain) => known.has(domain));
    if (!address)
      return [`${domains[0]}: no service in the catalogue has this address`];
    const { environment, id } = known.get(address);
    const live = project.canonical_deployment;
    if (!live) return [`${address}: no version is published`];
    const branch = environment === "production" ? "main" : "staging";
    const day = String(live.created_on).slice(0, 10);
    const commit = live.deployment_trigger?.metadata?.commit_hash ?? "";
    const missed = COMMIT.test(commit)
      ? missedChange(commit, branch, id)
      : null;
    if (missed === null)
      return [
        `${address}: the version of ${day} can't be matched to a commit; check it by hand`,
      ];
    return missed
      ? [
          `${address}: the version of ${day} is older than its code on ${branch}`,
        ]
      : [];
  });
}

/** Asks git whether the app's folder changed on the branch, over a day ago. */
export function gitMissedChange(commit, branch, id) {
  if (!(COMMIT.test(commit) && BRANCHES.has(branch))) return null;
  const name = FOLDER_OF_SERVICE[id] ?? id;
  const folder = [`apps/web/${name}`, `apps/pwa/${name}`].find((path) =>
    existsSync(`${root}${path}`)
  );
  // Built in another repository, such as the Bishop wiki: git can't tell.
  if (!folder) return false;
  try {
    const log = execFileSync(
      "git",
      [
        "log",
        "--first-parent",
        "--before=1 day ago",
        "--format=%h",
        `${commit}..origin/${branch}`,
        "--",
        folder,
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    );
    return log.trim() !== "";
  } catch {
    return null;
  }
}

export async function readProjects(account, token, request = fetch) {
  const projects = [];
  for (let page = 1; page <= 20; page += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each page says whether there is another.
    const response = await request(
      `${API}/accounts/${account}/pages/projects?page=${page}`,
      { headers: { Authorization: `Bearer ${token}` }, redirect: "error" }
    );
    if (!response.ok)
      throw new Error(`Cloudflare answered HTTP ${response.status}`);
    const { result, result_info: info } = await response.json();
    projects.push(...result);
    if (page >= (info?.total_pages ?? 1)) return projects;
  }
  throw new Error("Cloudflare listed more pages of projects than expected");
}

async function main() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } =
    process.env;
  if (!(account && token))
    throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID first");
  const projects = await readProjects(account, token);
  const findings = freshnessFindings(
    projects,
    readCatalogue(),
    gitMissedChange
  );
  process.stdout.write(
    findings.length
      ? `${findings.map((line) => `- ${line}\n`).join("")}`
      : `All ${projects.length} Pages projects are current.\n`
  );
  process.exitCode = findings.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
