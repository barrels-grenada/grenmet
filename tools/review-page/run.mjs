#!/usr/bin/env node
// Captures an app's key flows for a PR, publishes the filmstrip and updates
// the one PR comment.
//
//   node tools/review-page/run.mjs --pr 4000 --base-url http://localhost:3010
//   node tools/review-page/run.mjs --pr 4000 --app account --staging
//   options: --app <name> (repeatable; default bookings)
//            --base-url <url> (one app) | --staging (use stagingOrigin)
//            --root <dir> --serve-url <url> (publish dir and its public URL)
//            --update-baseline (store this run as the baseline; run it on dev)
//            --baseline-dir <dir> (default <root>/baseline)  --no-baseline
//            --sha <sha> (default: the PR head)  --no-comment  --repo owner/name
//
// Staging needs a Cloudflare Access service token: CF_ACCESS_CLIENT_ID and
// CF_ACCESS_CLIENT_SECRET, or ~/.config/grenmet-factory/staging-access-token
// (client id on line 1, secret on line 2). Sent only to staging hosts, never printed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";
import { applyBaselines, promoteBaselines } from "./baseline.mjs";
import { captureApp, parseAccessToken } from "./capture.mjs";
import { buildComment, upsertComment } from "./comment.mjs";
import { writeFilmstrip } from "./filmstrip.mjs";
import { parseFlowFile } from "./flows.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const APP_DIRS = ["apps/web", "apps/pwa"];
const DEFAULT_REPO = "barrels-grenada/grenmet";
const DEFAULT_ROOT =
  "/home/eugine/grenmet/.claude/worktrees/design-review/review";
const DEFAULT_SERVE = "http://marcus100:8472/review";
const TRAILING_SLASH = /\/$/u;
const say = (text) => process.stdout.write(`${text}\n`);
const REPO_RE = /^[\w.-]+\/[\w.-]+$/u;
const SHA_RE = /^[0-9a-f]{7,40}$/u;

const VALUE_FLAGS = {
  "--app": (options, value) => options.apps.push(value),
  "--baseline-dir": (options, value) => {
    options.baselineDir = value;
  },
  "--base-url": (options, value) => {
    options.baseUrl = value;
  },
  "--pr": (options, value) => {
    options.pr = Number(value);
  },
  "--repo": (options, value) => {
    options.repo = value;
  },
  "--root": (options, value) => {
    options.root = value;
  },
  "--serve-url": (options, value) => {
    options.serveUrl = value;
  },
  "--sha": (options, value) => {
    options.sha = value;
  },
};
const BOOLEAN_FLAGS = {
  "--no-comment": (options) => {
    options.comment = false;
  },
  "--update-baseline": (options) => {
    options.updateBaseline = true;
  },
  "--no-baseline": (options) => {
    options.baseline = false;
  },
  "--staging": (options) => {
    options.staging = true;
  },
};

function readFlags(argv, options) {
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (BOOLEAN_FLAGS[flag]) {
      BOOLEAN_FLAGS[flag](options);
      continue;
    }
    if (!VALUE_FLAGS[flag]) throw new Error(`Unknown argument: ${flag}`);
    i++;
    if (argv[i] === undefined) throw new Error(`${flag} needs a value`);
    VALUE_FLAGS[flag](options, argv[i]);
  }
}

export function parseArgs(argv) {
  const options = {
    apps: [],
    baseline: true,
    comment: true,
    pr: null,
    repo: DEFAULT_REPO,
  };
  readFlags(argv, options);
  if (!Number.isInteger(options.pr) || options.pr < 1)
    throw new Error("Pass --pr <number>.");
  if (options.apps.length === 0) options.apps = ["bookings"];
  if (!REPO_RE.test(options.repo))
    throw new Error("--repo must look like owner/name.");
  if (options.sha && !SHA_RE.test(options.sha))
    throw new Error("--sha must be a hex commit id.");
  if (options.baseUrl && options.apps.length > 1)
    throw new Error("--base-url takes one --app; use --staging for several.");
  if (!(options.baseUrl || options.staging))
    throw new Error("Pass --base-url <url> or --staging.");
  return options;
}

function flowFileFor(app) {
  for (const dir of APP_DIRS) {
    const file = join(repoRoot, dir, app, "review-flows.json");
    if (existsSync(file)) return file;
  }
  throw new Error(`No review-flows.json for app "${app}".`);
}

function prHeadSha(repo, pr) {
  const result = spawnSync(
    "gh",
    [
      "pr",
      "view",
      String(pr),
      "--repo",
      repo,
      "--json",
      "headRefOid",
      "--jq",
      ".headRefOid",
    ],
    { encoding: "utf8" }
  );
  if (result.status !== 0)
    throw new Error(`gh pr view failed: ${result.stderr}`);
  return result.stdout.trim();
}

/** The Access service token from the environment, else the local config file. */
function loadAccessToken() {
  const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
  if (id && secret) return { clientId: id, clientSecret: secret };
  const file = join(homedir(), ".config/grenmet-factory/staging-access-token");
  return existsSync(file)
    ? parseAccessToken(readFileSync(file, "utf8"))
    : undefined;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const sha = options.sha ?? prHeadSha(options.repo, options.pr);
  const root = options.root ?? DEFAULT_ROOT;
  const serve = (options.serveUrl ?? DEFAULT_SERVE).replace(TRAILING_SLASH, "");
  const outDir = join(root, `pr-${options.pr}`, sha);
  mkdirSync(outDir, { recursive: true });

  const accessToken = loadAccessToken();

  const flows = [];
  const baseUrls = {};
  for (const app of options.apps) {
    const parsed = parseFlowFile(
      JSON.parse(readFileSync(flowFileFor(app), "utf8"))
    );
    const baseUrl = options.baseUrl ?? parsed.stagingOrigin;
    if (!baseUrl)
      throw new Error(`${app} has no stagingOrigin; pass --base-url.`);
    baseUrls[app] = baseUrl;
    flows.push(
      ...(await captureApp({
        baseUrl,
        accessToken,
        onProgress: (text) => say(`capturing ${text}`),
        outDir,
        parsed,
      }))
    );
  }

  const manifest = {
    baseUrls,
    flows,
    generatedAt: new Date().toISOString(),
    pr: options.pr,
    sha,
    title: `PR #${options.pr} review page (${sha.slice(0, 9)})`,
  };
  const baselineDir = options.baselineDir ?? join(root, "baseline");
  if (options.updateBaseline) {
    const count = promoteBaselines(manifest, { baselineDir, outDir });
    say(`baseline updated: ${count} screenshots in ${baselineDir}`);
  } else if (options.baseline) {
    const summary = applyBaselines(manifest, { baselineDir, outDir });
    say(
      `baseline: ${summary.changed} changed of ${summary.compared} compared, ${summary.missing} without a baseline`
    );
  }
  writeFilmstrip(outDir, manifest);
  const url = `${serve}/pr-${options.pr}/${sha}/`;
  say(`published ${url}`);
  if (options.comment && !options.updateBaseline) {
    const result = upsertComment({
      body: buildComment({ manifest, sha, url }),
      pr: options.pr,
      repo: options.repo,
    });
    say(`PR comment ${result.action} (${result.id})`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
