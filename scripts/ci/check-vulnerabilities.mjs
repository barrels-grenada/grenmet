import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
const wildcard = /[?*]/u;
const severities = new Set(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const text = (value) => typeof value === "string" && value.trim().length > 0;
const key = (item) =>
  JSON.stringify([
    item.scope,
    item.vulnerability,
    item.package,
    item.installedVersion,
  ]);
function timestamp(value) {
  assert.ok(
    typeof value === "string" && utcTimestamp.test(value),
    "Exception timestamps must be UTC ISO timestamps"
  );
  const date = new Date(value);
  assert.ok(
    Number.isFinite(date.getTime()) &&
      date.toISOString() === value.replace("Z", ".000Z"),
    "Invalid exception timestamp"
  );
  return date.getTime();
}
function validateExceptions(policy, now) {
  assert.ok(
    policy?.schemaVersion === 1 && Array.isArray(policy.exceptions),
    "Invalid exception policy"
  );
  const exceptions = new Map();
  for (const item of policy.exceptions) {
    for (const field of [
      "scope",
      "vulnerability",
      "package",
      "installedVersion",
      "reason",
      "owner",
    ]) {
      assert.ok(text(item?.[field]), `Exception requires ${field}`);
    }
    for (const field of [
      "scope",
      "vulnerability",
      "package",
      "installedVersion",
    ])
      assert.ok(
        !wildcard.test(item[field]),
        "Wildcard exceptions are forbidden"
      );
    const start = timestamp(item.reviewedAt);
    const end = timestamp(item.expiresAt);
    assert.ok(
      start <= now.getTime() &&
        end > now.getTime() &&
        end > start &&
        end - start <= 14 * 86_400_000,
      "Exception expired, future-dated, or longer than 14 days"
    );
    assert.ok(!exceptions.has(key(item)), "Duplicate exception");
    exceptions.set(key(item), item);
  }
  return exceptions;
}
export function evaluate(report, policy, scope, now = new Date()) {
  assert.ok(text(scope) && Number.isFinite(now.getTime()));
  const exceptions = validateExceptions(policy, now);
  assert.ok(
    report?.SchemaVersion === 2 &&
      report.ArtifactType === "container_image" &&
      Array.isArray(report.Results) &&
      report.Results.length > 0,
    "Missing or unsupported image scan report"
  );
  const blocked = [];
  const excepted = [];
  let reported = 0;
  for (const result of report.Results) {
    assert.ok(
      text(result?.Target) && text(result.Type),
      "Malformed scan target"
    );
    assert.ok(
      result.Vulnerabilities === undefined ||
        Array.isArray(result.Vulnerabilities),
      "Malformed vulnerability list"
    );
    for (const finding of result.Vulnerabilities ?? []) {
      assert.ok(
        text(finding?.VulnerabilityID) &&
          text(finding.PkgName) &&
          text(finding.InstalledVersion) &&
          severities.has(finding.Severity),
        "Malformed vulnerability finding"
      );
      assert.ok(
        finding.FixedVersion === undefined ||
          typeof finding.FixedVersion === "string",
        "Malformed fixed version"
      );
      reported += 1;
      if (
        !(
          ["HIGH", "CRITICAL"].includes(finding.Severity) &&
          finding.FixedVersion?.trim()
        )
      )
        continue;
      const item = {
        scope,
        vulnerability: finding.VulnerabilityID,
        package: finding.PkgName,
        installedVersion: finding.InstalledVersion,
        fixedVersion: finding.FixedVersion,
        target: result.Target,
      };
      const exception = exceptions.get(key(item));
      if (exception)
        excepted.push({
          ...item,
          owner: exception.owner,
          reason: exception.reason,
          expiresAt: exception.expiresAt,
        });
      else blocked.push(item);
    }
  }
  return { reported, blocked, excepted };
}
const FIX_BRANCH = "agent/image-patch-";
const APP_SLUG = /^[A-Za-z0-9-]+$/u;

/**
 * A blocked scan on a pull request is the author's problem only when the PR
 * changes the image's Dockerfile. Otherwise the finding is in the base image
 * (an OS package CVE published after the last build) and every PR fails it
 * until the daily image scan's fix PR lands (18 Dec 2026). Returns the line to
 * print, or "" when nothing useful is known.
 *   files: file names of the PR's diff, or null when unknown.
 *   fixPrUrl: the open agent/image-patch-* PR, or "" when there is none.
 */
export function baseImageNote(scope, files, fixPrUrl) {
  const dockerfile = String(scope).split("#")[0];
  if (!Array.isArray(files) || files.includes(dockerfile)) return "";
  const fix = fixPrUrl
    ? `the open fix PR is ${fixPrUrl}; it lands, then merge dev into your branch`
    : `no open ${FIX_BRANCH}* PR yet: run the Daily image scan workflow (gh workflow run image-scan-daily.yml) to open one`;
  return `base-image finding, not your change: this PR does not touch ${dockerfile}; ${fix}.`;
}

/**
 * True only when every blocked finding sits in a Trivy OS-package result
 * (Class "os-pkgs"). Language-package findings (lockfiles) are the PR's own.
 */
export function onlyOsFindings(report, blocked) {
  if (!blocked.length) return false;
  const classes = new Map(
    (report?.Results ?? []).map((result) => [result.Target, result.Class])
  );
  return blocked.every((item) => classes.get(item.target) === "os-pkgs");
}

const fixPrFilter = (slug) =>
  `[.[] | select(.isCrossRepository == false and .author.login == "app/${slug}" and (.headRefName | test("^agent/image-patch-[0-9]{4}-[0-9]{2}-[0-9]{2}$"))) | .url] | first // ""`;

function gh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", timeout: 30_000 });
  return r.status === 0 ? r.stdout : null;
}

/** Reads the PR diff and the open fix PR from GitHub; every failure is "unknown". */
export function lookupNote(scope, env = process.env, read = gh) {
  const repo = env.GITHUB_REPOSITORY;
  if (!(repo && env.GH_TOKEN)) return "";
  let number = null;
  if (env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_EVENT_PATH) {
    try {
      number = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"))
        ?.pull_request?.number;
    } catch {
      return "";
    }
  }
  if (!Number.isSafeInteger(number)) return "";
  const listed = read([
    "api",
    "--paginate",
    `repos/${repo}/pulls/${number}/files?per_page=100`,
    "--jq",
    ".[].filename",
  ]);
  if (listed === null) return "";
  const slug = (env.IMAGE_FIX_APP_SLUG ?? "").trim();
  // Same filter as image-scan-daily.yml: same-repo, image-fix App, dated branch.
  // Without the App slug no PR can be verified, so none is named.
  const open = APP_SLUG.test(slug)
    ? read([
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        "open",
        "--base",
        "dev",
        "--json",
        "url,headRefName,isCrossRepository,author",
        "--jq",
        fixPrFilter(slug),
      ])
    : "";
  return baseImageNote(
    scope,
    listed.split("\n").filter(Boolean),
    (open ?? "").trim()
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [
      reportPath,
      scope,
      policyPath = ".github/security/vulnerability-exceptions.json",
    ] = process.argv.slice(2);
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const result = evaluate(
      report,
      JSON.parse(readFileSync(policyPath, "utf8")),
      scope
    );
    console.log(JSON.stringify(result, null, 2));
    if (result.blocked.length) {
      process.exitCode = 1;
      const note = onlyOsFindings(report, result.blocked)
        ? lookupNote(scope)
        : "";
      if (note) console.error(note);
    }
  } catch (error) {
    console.error(`Vulnerability gate failed: ${error.message}`);
    process.exitCode = 1;
  }
}
