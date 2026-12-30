// Automatic production rollback decision (issue #2338).
//
// When a release published through pipeline-prod.yml fails external acceptance
// (core.sh phase `smoke`), the pipeline redeploys the previous published release,
// but only when that is safe and only once:
//
//   - the rollback target is the newest published vX.Y.Z below the failed tag
//     that production accepted: its API image carries the release tag, which
//     publish-tags sets only after a successful deploy. Drafts, prereleases, the
//     failed tag and earlier releases that themselves failed are skipped;
//   - no Alembic migration between the two tags is a contract migration
//     (`CONTRACT = ` marker, docs/api/development.md). Expand-only migrations
//     leave a schema the previous code still runs on;
//   - no other database (weather products, wxwatch, eRegister, janitorial,
//     transport) got a new migration, unless the previous release can accept a
//     newer revision there (its prestart calls `ahead-others`). Without that,
//     its prestart refuses to start (src/operations/rollback_preflight.py) and
//     the rollback deploy fails;
//   - every added migration file is at a path this script knows. For any other
//     it cannot tell which database it changes, so it stops;
//   - this failed release was not already rolled back once.
//
// Every failure outside the acceptance phase (or in an unknown phase) is a
// `stop`: the pipeline reports it in an incident issue but never rolls back.
//
// The marker does not show every change that older code cannot work with (a new
// CHECK rule, a trigger that refuses writes, a NOT NULL column added in plain SQL).
// So a `rollback` names every added migration, and the person who approves it reads
// them. It does not look at the CMS database, whose migrations are Payload's own:
// that person reads those too (release runbook, "CMS migrations").
//
//   rollback-decision.mjs decide    FAILED_TAG, FAILED_PHASE, ALREADY_ROLLED_BACK
//   rollback-decision.mjs digests   PREVIOUS_TAG: repo@digest of each release image
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { digestOf, imageRepositories } from "./promote-images.mjs";
import { webApps } from "./release-scope.mjs";

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/u;
const COMMIT = /^[0-9a-f]{40}$/u;

/** Every Alembic history: the main one and each domain's own. */
export const MIGRATION_PATHS = [
  "apps/api/fastapi/alembic/versions/*.py",
  "apps/api/fastapi/src/*/migrations/versions/*.py",
];
const PRESTART = "apps/api/fastapi/scripts/prestart.sh";
const SKIP_COMMAND = "src.operations.schema_release ahead-others";
const MAIN_MIGRATION = /^apps\/api\/fastapi\/alembic\/versions\/[^/]+\.py$/u;
const DOMAIN_MIGRATION =
  /^apps\/api\/fastapi\/src\/([^/]+)\/migrations\/versions\/[^/]+\.py$/u;

/**
 * The Deploy input that makes core.sh refuse a stale rollback. The rollback runs
 * the previous release's own deploy.yml, so that release must already have it.
 */
export const GUARD_INPUT = "expected_current_sha";

/** Whether a release's Deploy workflow accepts the stale-rollback guard input. */
export function hasStaleRollbackGuard(tag, git) {
  let workflow;
  try {
    workflow = git(["show", `${tag}:.github/workflows/deploy.yml`]);
  } catch {
    return false;
  }
  return workflow.includes(`\n      ${GUARD_INPUT}:\n`);
}

/** The phase core.sh reports when the release runs but fails acceptance. */
export const ACCEPTANCE_PHASE = "smoke";

function versionOf(tag) {
  const match = RELEASE_TAG.exec(tag ?? "");
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Published vX.Y.Z releases below the failed tag, newest first. Ordering is by
 * version, not publish date: tags are strictly increasing (release runbook).
 */
export function earlierReleases(failedTag, releases) {
  const failed = versionOf(failedTag);
  if (!failed) throw new Error(`Not a vX.Y.Z release tag: ${failedTag}`);
  const earlier = [];
  for (const release of releases) {
    if (release.isDraft || release.isPrerelease) continue;
    if (release.tagName === failedTag) continue;
    const version = versionOf(release.tagName);
    if (!version || compareVersions(version, failed) >= 0) continue;
    earlier.push({ tag: release.tagName, version });
  }
  return earlier
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((release) => release.tag);
}

/**
 * The newest earlier release production accepted, or null. `isAccepted(tag)`
 * says whether the release's accepted images exist; a release that itself
 * failed in production never got them, so it is passed over.
 */
export function previousRelease(failedTag, releases, isAccepted = () => true) {
  return (
    earlierReleases(failedTag, releases).find((tag) => isAccepted(tag)) ?? null
  );
}

/** Whether production accepted a release: publish-tags tagged its API image. */
export function acceptedRelease(tag, { owner, repository, docker }) {
  if (!versionOf(tag)) return false;
  const [api] = imageRepositories(owner, repository);
  return digestOf(`${api.repo}:${tag}`, docker) !== null;
}

/**
 * Migration files added between the tags, of every history. Only an
 * added file holds a revision the failed deploy ran for the first time: a file
 * the previous release already shipped was applied while that release was live,
 * so a later edit to it (v1.17.0 edited 2026-11-29_payments_wipay.py) changes no
 * production schema. Rename detection is off, so a renamed file (which may also
 * have been edited into a new revision) counts as added and is checked too.
 */
function addedMigrations(previousTag, failedTag, git) {
  return git([
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    `${previousTag}..${failedTag}`,
    "--",
    ...MIGRATION_PATHS,
  ])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Added migration files that this script cannot match to a database: in a deeper
 * folder, or with a name that git prints quoted (a letter outside ASCII).
 */
export function unknownMigrations(previousTag, failedTag, git) {
  return addedMigrations(previousTag, failedTag, git).filter(
    (path) => !(MAIN_MIGRATION.test(path) || DOMAIN_MIGRATION.test(path))
  );
}

/** The databases other than the main one that got a new migration, by name. */
export function otherDatabasesAhead(previousTag, failedTag, git) {
  const names = addedMigrations(previousTag, failedTag, git)
    .map((path) => DOMAIN_MIGRATION.exec(path)?.[1])
    .filter(Boolean);
  return [...new Set(names)].sort();
}

/** Whether a release's prestart can skip another database that is ahead of it. */
export function acceptsOtherDatabasesAhead(tag, git) {
  try {
    return git(["show", `${tag}:${PRESTART}`]).includes(SKIP_COMMAND);
  } catch {
    return false;
  }
}

/** The added migrations that carry a CONTRACT marker. */
export function contractMigrations(previousTag, failedTag, git) {
  const changed = addedMigrations(previousTag, failedTag, git);
  if (changed.length === 0) return [];
  let found;
  try {
    found = git([
      "grep",
      "-l",
      "-E",
      "^CONTRACT = ",
      failedTag,
      "--",
      ...changed,
    ]);
  } catch (error) {
    // git grep exits 1 when nothing matches; anything else is a real failure.
    if (error.status === 1) return [];
    throw error;
  }
  const prefix = `${failedTag}:`;
  return found
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : line))
    .sort();
}

/**
 * Whether to roll back. Returns { decision, reason, previousTag, contracts }:
 * `rollback`, or `stop` (alert a person instead). A failure outside the
 * acceptance phase is always a `stop`: core.sh already kept or reported the
 * previous release, and only an acceptance failure is rolled back.
 */
export function decide({
  failedTag,
  failedPhase,
  alreadyRolledBack,
  releases,
  isAccepted,
  git,
}) {
  if (typeof isAccepted !== "function")
    throw new Error("isAccepted is required to choose a release that ran");
  // Deploy failed but did not say where (core delivery never ran, or the output
  // did not reach the pipeline): a person must look, so this is not silent.
  if (!failedPhase)
    return {
      decision: "stop",
      reason:
        "the deploy failed but its failed phase is unknown, so no automatic rollback was attempted",
      previousTag: "",
      contracts: [],
    };
  if (failedPhase !== ACCEPTANCE_PHASE)
    return {
      decision: "stop",
      reason: `the deploy failed in phase '${failedPhase}', before external acceptance; there is no automatic rollback for this phase`,
      previousTag: "",
      contracts: [],
    };
  if (alreadyRolledBack)
    return {
      decision: "stop",
      reason: `${failedTag} was already rolled back once; an automatic rollback never runs twice`,
      previousTag: "",
      contracts: [],
    };
  const earlier = earlierReleases(failedTag, releases);
  if (earlier.length === 0)
    return {
      decision: "stop",
      reason: `no published release precedes ${failedTag}`,
      previousTag: "",
      contracts: [],
    };
  const previousTag = earlier.find((tag) => isAccepted(tag)) ?? null;
  if (!previousTag)
    return {
      decision: "stop",
      reason: `no earlier release has images production accepted (none of ${earlier.slice(0, 5).join(", ")} carries its release image tag), so there is no known-good release to roll back to`,
      previousTag: "",
      contracts: [],
    };
  // First: the checks below would leave such a file out.
  const unknown = unknownMigrations(previousTag, failedTag, git);
  if (unknown.length > 0)
    return {
      decision: "stop",
      reason: `cannot tell which database these added migrations change: ${unknown.join(", ")}`,
      previousTag,
      contracts: [],
    };
  const contracts = contractMigrations(previousTag, failedTag, git);
  if (contracts.length > 0)
    return {
      decision: "stop",
      reason: `${failedTag} adds a contract migration since ${previousTag} (${contracts.join(", ")}), so ${previousTag} may not run on the new schema`,
      previousTag,
      contracts,
    };
  const ahead = otherDatabasesAhead(previousTag, failedTag, git);
  if (ahead.length > 0 && !acceptsOtherDatabasesAhead(previousTag, git))
    return {
      decision: "stop",
      reason: `${previousTag} does not start on the databases that ${failedTag} migrated (${ahead.join(", ")}): it accepts a newer revision only in the main database, so its deploy would fail in phase 'migrations'`,
      previousTag,
      contracts,
    };
  if (!hasStaleRollbackGuard(previousTag, git))
    return {
      decision: "stop",
      reason: `${previousTag}'s Deploy workflow predates the stale-rollback guard (no ${GUARD_INPUT} input), so an automatic rollback to it could be approved after production moved on`,
      previousTag,
      contracts,
    };
  const added = addedMigrations(previousTag, failedTag, git);
  const read =
    added.length > 0
      ? `. No marker shows a new rule or trigger that refuses what ${previousTag} writes, so before you approve, read (${added.join(", ")})`
      : "";
  return {
    decision: "rollback",
    reason: `${failedTag} failed external acceptance and adds no contract migration since ${previousTag}${read}`,
    previousTag,
    contracts,
  };
}

/**
 * The digests production accepted for a release. `publish-tags` tags every
 * deployed digest with the release tag only after the production deploy passed,
 * so `<repo>:<tag>` is exactly what ran (the list the release runbook copies from
 * the promotion run summary for a manual rollback). An image the release did not
 * have is left out; the API image is required. The list comes from this checkout,
 * the failed release, so it also asks for the images of sites that have left the
 * server since: without them the previous release's own deploy refuses its containers.
 */
export function releaseDigests(tag, { owner, repository, docker }) {
  if (!versionOf(tag)) throw new Error(`Not a vX.Y.Z release tag: ${tag}`);
  const digests = [];
  for (const { key, repo } of imageRepositories(owner, repository, webApps)) {
    const digest = digestOf(`${repo}:${tag}`, docker);
    if (digest) digests.push(`${repo}@${digest}`);
    else if (key === "api")
      throw new Error(
        `${repo}:${tag} does not exist; ${tag} has no accepted images`
      );
  }
  return digests.join(" ");
}

function run(command) {
  return (args) =>
    execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
}

function output(values) {
  const lines = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, lines);
  process.stdout.write(lines);
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command] = process.argv.slice(2);
  const env = process.env;
  const git = run("git");
  const gh = run("gh");
  try {
    if (command === "decide") {
      if (!versionOf(env.FAILED_TAG))
        throw new Error("FAILED_TAG must be vX.Y.Z");
      const releases = JSON.parse(
        gh([
          "release",
          "list",
          "--repo",
          env.GITHUB_REPOSITORY,
          "--limit",
          "100",
          "--json",
          "tagName,isDraft,isPrerelease",
        ])
      );
      const docker = run("docker");
      const result = decide({
        failedTag: env.FAILED_TAG,
        failedPhase: env.FAILED_PHASE ?? "",
        alreadyRolledBack: env.ALREADY_ROLLED_BACK === "true",
        releases,
        isAccepted: (tag) =>
          acceptedRelease(tag, {
            owner: env.GITHUB_REPOSITORY_OWNER,
            repository: env.GITHUB_REPOSITORY,
            docker,
          }),
        git,
      });
      let previousSha = "";
      if (result.decision === "rollback") {
        previousSha = git(["rev-list", "-n", "1", result.previousTag]).trim();
        if (!COMMIT.test(previousSha))
          throw new Error(`Cannot resolve the commit of ${result.previousTag}`);
      }
      output({
        decision: result.decision,
        reason: result.reason,
        previous_tag: result.previousTag,
        previous_sha: previousSha,
      });
      summary(
        `Automatic rollback for ${env.FAILED_TAG}: **${result.decision}**. ${result.reason}.`
      );
    } else if (command === "digests") {
      const digests = releaseDigests(env.PREVIOUS_TAG ?? "", {
        owner: env.GITHUB_REPOSITORY_OWNER,
        repository: env.GITHUB_REPOSITORY,
        docker: run("docker"),
      });
      output({ digests });
      summary(
        `Accepted digests of ${env.PREVIOUS_TAG}:\n\n${digests
          .split(" ")
          .map((entry) => `- \`${entry}\``)
          .join("\n")}`
      );
    } else {
      throw new Error("Usage: rollback-decision.mjs decide|digests");
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
