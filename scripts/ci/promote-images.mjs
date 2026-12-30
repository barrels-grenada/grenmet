// Build once, promote by digest (issue #1019).
//
// Images are built when a change lands on dev and tagged `tree-<git tree>`.
// Staging and main are merge commits of dev, so a commit there has the same git
// tree as the dev commit it came from; promotion finds the images by tree,
// checks that the dev commit passed the required checks, and retags the exact
// digests. Production promotes only digests that staging deployed and accepted
// (`staging-journeys-verified-tree-<tree>`; the old `staging-verified-tree-<tree>` only during the transition release).
//
//   promote-images.mjs plan              dev: which images to build, which to reuse
//   promote-images.mjs reuse             dev: retag unchanged images to this tree
//   promote-images.mjs promote <target>  staging | production: verify and retag
//   promote-images.mjs verified          staging: after smoke and journeys passed,
//                                        record the digests of STAGING_SHA (ADR-0081)
//   promote-images.mjs verified-legacy   transition only: the old tag, right after the deploy
//   promote-images.mjs list-legacy-verified  read-only: old tags on trees never released
//   promote-images.mjs publish-release   production: move latest and the release tag
//   promote-images.mjs retag <repo> <digest> <tag...>  one image; the commands above start it
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  requiredChecks,
  sourceCommit,
  treeOf,
  verifyChecks,
} from "./promotion-checks.mjs";
import { webImages } from "./release-scope.mjs";
import { changedPaths, selectImages } from "./select-images.mjs";

const TREE = /^[0-9a-f]{40}$/u;

/** Written only after the staging smoke AND journeys passed (ADR-0081, #3064). */
export const VERIFIED_PREFIX = "staging-journeys-verified-tree-";
/** Written by the old staging pipeline right after the deploy, before any test. */
export const LEGACY_PREFIX = "staging-verified-tree-";
/**
 * Rollout switch. `workflow_run` workflows run the default branch's copy, so
 * until the release carrying the gate is on main, main's staging-smoke has no
 * `verify` job and nothing writes the new tag: that first release can only be
 * verified by the old tag. While true, production accepts the old tag when the
 * new one is absent and pipeline-staging keeps its `mark-verified` job. The
 * follow-up PR after that release sets this to false and deletes the job;
 * from then on the old tag never verifies a tree.
 */
export const LEGACY_VERIFIED_TAG = true;
const COMMIT = /^[0-9a-f]{40}$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const WHITESPACE = /\s+/u;

/** Every release image repository: the API first, then the web images. */
export function imageRepositories(owner, repository, images = webImages) {
  if (!(owner && repository)) {
    throw new Error(
      "GITHUB_REPOSITORY_OWNER and GITHUB_REPOSITORY must be set to resolve image repositories"
    );
  }
  return [
    { key: "api", repo: `ghcr.io/${repository.toLowerCase()}` },
    ...images.map((image) => ({
      key: image.image,
      repo: `ghcr.io/${owner.toLowerCase()}/barrelsgd-${image.image}`,
    })),
  ];
}

/** Image config labels of a digest; fails closed when they cannot be read. */
export function labelsOf(repo, digest, docker) {
  let config;
  try {
    const parsed = JSON.parse(
      docker([
        "buildx",
        "imagetools",
        "inspect",
        `${repo}@${digest}`,
        "--format",
        "{{json .Image}}",
      ])
    );
    config = parsed.config ?? parsed["linux/amd64"]?.config;
  } catch {
    config = null;
  }
  if (!config)
    throw new Error(`Cannot read the image labels of ${repo}@${digest}`);
  return config.Labels ?? {};
}

/**
 * Checks where an image really came from. A reused image keeps the labels of
 * the commit that built it, which may be an older dev commit, so equality with
 * the promoted commit is wrong. Instead the labelled commit must (a) be the
 * promoted source or an ancestor of it on dev, (b) have exactly the labelled
 * tree, and (c) have passed the required checks itself. `ctx.passed` caches
 * checks per commit.
 */
export function verifyLabels(repo, digest, ctx, docker) {
  const { git, gh, repository, checks, source, passed } = ctx;
  const labels = labelsOf(repo, digest, docker);
  const commit = labels["org.opencontainers.image.revision"];
  const labelTree = labels["gd.barrels.tree"];
  const where = `${repo}@${digest} was built from`;
  if (!(COMMIT.test(commit ?? "") && TREE.test(labelTree ?? "")))
    throw new Error(`${where} an unknown commit or tree (labels missing)`);
  try {
    git(["merge-base", "--is-ancestor", commit, source]);
  } catch {
    throw new Error(
      `${where} commit ${commit}, which is not the promoted dev commit ${source} or one of its ancestors`
    );
  }
  if (treeOf(commit, git) !== labelTree)
    throw new Error(
      `${where} tree ${labelTree}, but commit ${commit} has a different tree`
    );
  if (!passed.has(commit)) {
    verifyChecks(commit, checks, gh, repository);
    passed.add(commit);
  }
}

export function digestOf(reference, docker) {
  let digest;
  try {
    digest = docker([
      "buildx",
      "imagetools",
      "inspect",
      reference,
      "--format",
      "{{.Manifest.Digest}}",
    ]).trim();
  } catch {
    return null;
  }
  return DIGEST.test(digest) ? digest : null;
}

/** How often a just-written tag is read back before the promotion gives up. */
export const RETAG_READS = 6;

/**
 * Adds tags to an existing digest, then checks they resolve to it. The registry
 * can briefly answer "not found" for a tag it has just written (v1.16.0
 * production, 1 Dec 2026), so a tag that resolves to nothing is read again
 * after a pause. A tag that resolves to another digest fails at once.
 */
export function retag(
  repo,
  digest,
  tags,
  docker,
  pause = () => execFileSync("sleep", ["5"])
) {
  docker([
    "buildx",
    "imagetools",
    "create",
    ...tags.flatMap((tag) => ["--tag", `${repo}:${tag}`]),
    `${repo}@${digest}`,
  ]);
  for (const tag of tags) {
    let actual = digestOf(`${repo}:${tag}`, docker);
    for (let read = 1; actual === null && read < RETAG_READS; read += 1) {
      console.log(`${repo}:${tag} not readable yet; reading again.`);
      pause();
      actual = digestOf(`${repo}:${tag}`, docker);
    }
    if (actual !== digest)
      throw new Error(
        `${repo}:${tag} resolves to ${actual ?? "nothing"}, expected ${digest}`
      );
  }
}

/** Images retagged at the same time. Each one waits on the registry, not the CPU. */
export const RETAG_PARALLEL = 5;

/** Runs `retag` for one image in its own process, writing to this job's log. */
async function retagProcess({ repo, digest, tags }) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "retag", repo, digest, ...tags],
    { stdio: ["ignore", "inherit", "inherit"] }
  );
  const [code, signal] = await once(child, "exit");
  if (code !== 0)
    throw new Error(
      `Retagging ${repo}@${digest} failed (${signal ?? `exit ${code}`})`
    );
}

/**
 * Retags `jobs` ({ repo, digest, tags }) a few at a time. Callers finish every
 * check first and only collect jobs, so nothing is tagged before all images
 * passed. After a failure no new image starts, the ones already running
 * finish, and the whole step fails; a re-run repeats the same tags safely.
 */
export async function retagAll(
  jobs,
  { start = retagProcess, parallel = RETAG_PARALLEL } = {}
) {
  const waiting = [...jobs];
  const failures = [];
  const worker = async () => {
    while (waiting.length && !failures.length) {
      try {
        await start(waiting.shift());
      } catch (error) {
        failures.push(error.message);
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  if (failures.length) throw new Error(failures.join("; "));
}

/** dev: images the change touches, or that the previous tree lacks, get built. */
export function plan({ event, git, docker, owner, repository }) {
  const tree = treeOf(event.after, git);
  let selection;
  let previousTree = null;
  try {
    selection = selectImages(changedPaths(event, git), "affected");
    previousTree = treeOf(event.before, git);
  } catch {
    selection = selectImages([], "full");
  }
  const repos = imageRepositories(owner, repository);
  // Already built for this tree (a re-run, or a dispatch for a finished
  // commit): nothing to do for those images.
  const present = new Set(
    repos
      .filter(({ repo }) => digestOf(`${repo}:tree-${tree}`, docker))
      .map(({ key }) => key)
  );
  const build = new Set([
    ...(selection.api ? ["api"] : []),
    ...selection.web.map((image) => image.image),
  ]);
  const reuse = [];
  for (const { key, repo } of repos) {
    if (present.has(key)) {
      build.delete(key);
      continue;
    }
    if (build.has(key)) continue;
    const digest =
      previousTree && digestOf(`${repo}:tree-${previousTree}`, docker);
    if (digest) reuse.push({ key, repo, digest });
    else build.add(key);
  }
  return {
    tree,
    api: build.has("api"),
    web: webImages.filter((image) => build.has(image.image)),
    reuse,
  };
}

/**
 * Transition release only (LEGACY_VERIFIED_TAG): a tree the old pipeline marked
 * verified right after the deploy. Used only when the whole old set exists.
 */
function legacyFallback(current, resolve, tree) {
  const legacy = resolve(`${LEGACY_PREFIX}${tree}`);
  if (legacy.absent.length) return current;
  console.log(
    `Tree ${tree} has only the legacy staging-verified tag (transition release).`
  );
  return legacy;
}

/**
 * staging-sha-<commit> is what the release gate reads back, so it never moves
 * to another digest (CodeRabbit finding on #3104).
 */
function refuseMovedStagingTags(digests, sha, docker) {
  for (const { repo, digest } of digests) {
    const existing = digestOf(`${repo}:staging-sha-${sha}`, docker);
    if (existing && existing !== digest)
      throw new Error(
        `${repo}:staging-sha-${sha} already points at ${existing}, not ${digest}; refusing to move it`
      );
  }
}

const STAGING_HISTORY_DEPTH = "500";
// gh pages internally up to this many runs, newest created first.
const SMOKE_RUNS_LIMIT = "500";
// Builds one promotion may start for its commit before it gives up early.
const MAX_DEV_BUILDS = 3;
// More merges than this between a commit and its promotion are not expected.
const BUILDS_LISTED = "100";
// staging-smoke.yml names each run for the staging commit it tested. The run's
// own headSha/headBranch are main's (it is a workflow_run run), so the title is
// the only link; a run without the commit in its title never counts.
// The job in staging-smoke.yml that needs smoke and journeys green.
const SMOKE_VERIFY_JOB = "Record staging-verified images";
const SMOKE_TITLE = /^Staging Smoke ([0-9a-f]{40})$/u;

/**
 * Production only, a no-op for staging (ADR-0081, #3129): the newest Staging Smoke run across every
 * staging commit with this tree must have concluded `success`. A tag is never
 * removed on failure, so a red rerun after a pass is only visible here; a later
 * green rerun unblocks the tree. Newest means last updated, because a rerun
 * keeps its run's creation time.
 */
export function assertNewestSmokeGreen({ target, tree, git, gh }) {
  if (target !== "production") return;
  const commits = new Set(
    git([
      "log",
      "--format=%H %T",
      "-n",
      STAGING_HISTORY_DEPTH,
      "origin/staging",
    ])
      .split("\n")
      .map((line) => line.trim().split(" "))
      .filter(([, commitTree]) => commitTree === tree)
      .map(([commit]) => commit)
  );
  // Only main's copy of the workflow produces workflow_run runs on main; a run
  // from a branch or fork edit of the file has another event or branch and is
  // ignored, so it can neither hide a red run nor block a release.
  const runs = JSON.parse(
    gh([
      "run",
      "list",
      "--workflow",
      "staging-smoke.yml",
      "--event",
      "workflow_run",
      "--branch",
      "main",
      "--limit",
      SMOKE_RUNS_LIMIT,
      "--json",
      "databaseId,displayTitle,conclusion,updatedAt,url,event,headBranch",
    ])
  )
    .filter(
      (entry) => entry.event === "workflow_run" && entry.headBranch === "main"
    )
    .map((entry) => ({
      ...entry,
      stagingSha: SMOKE_TITLE.exec(entry.displayTitle ?? "")?.[1],
      updated: Date.parse(entry.updatedAt),
    }))
    .filter((entry) => commits.has(entry.stagingSha));
  if (!runs.length)
    throw new Error(
      `No Staging Smoke run found for tree ${tree}; staging has not accepted it`
    );
  if (runs.some((entry) => Number.isNaN(entry.updated)))
    throw new Error(
      `A Staging Smoke run for tree ${tree} has no valid update time; refusing`
    );
  const newest = runs.reduce((best, entry) =>
    entry.updated > best.updated ||
    (entry.updated === best.updated && entry.databaseId > best.databaseId)
      ? entry
      : best
  );
  const label = `run ${newest.databaseId}, staging commit ${newest.stagingSha.slice(0, 9)}, ${newest.url ?? "no url"}`;
  if (newest.conclusion !== "success")
    throw new Error(
      `The newest Staging Smoke run for tree ${tree} (${label}) is ${newest.conclusion || "not finished"}, not success; fix and re-run it`
    );
  // A failed staging deploy skips smoke, journeys and verify, and its report
  // job still ends the run as success: only the verify job proves they passed.
  const { jobs = [] } = JSON.parse(
    gh(["run", "view", String(newest.databaseId), "--json", "jobs"])
  );
  const verify = jobs.find((job) => job.name === SMOKE_VERIFY_JOB);
  if (verify?.conclusion !== "success")
    throw new Error(
      `The newest Staging Smoke run for tree ${tree} (${label}) did not pass smoke and journeys (${SMOKE_VERIFY_JOB}: ${verify?.conclusion ?? "missing"}); fix and re-run it`
    );
}

/** True while a Dev Images run for this commit is waiting or running. */
function devBuildRunning(source, gh) {
  const running = gh([
    "run",
    "list",
    "--workflow",
    "dev-images.yml",
    "--limit",
    BUILDS_LISTED,
    "--json",
    "headSha,status,displayTitle",
    "--jq",
    // A push run has the commit as headSha; a dispatched run carries it in
    // its run-name (dev-images.yml), as its own headSha is the dev head.
    `[.[] | select((.headSha == "${source}" or (.displayTitle | contains("${source}"))) and .status != "completed")] | length`,
  ]).trim();
  return running !== "0";
}

/**
 * How the newest Dev Images run for this commit ended, "" when none is listed or
 * GitHub cannot say.
 */
function lastBuildEnded(source, gh) {
  try {
    return gh([
      "run",
      "list",
      "--workflow",
      "dev-images.yml",
      "--limit",
      BUILDS_LISTED,
      "--json",
      "headSha,conclusion,displayTitle",
      "--jq",
      `[.[] | select(.headSha == "${source}" or (.displayTitle | contains("${source}")))][0].conclusion // ""`,
    ]).trim();
  } catch {
    return "";
  }
}

/** The same question while waiting: one failed read must not end the wait. */
function stillBuilding(source, gh) {
  try {
    return devBuildRunning(source, gh);
  } catch {
    return true;
  }
}

/**
 * Starts the dev build when none is running and waits for its images. GitHub
 * keeps one waiting run per concurrency group, so a build that waits here can
 * still be dropped by the next merge into dev: look again after every pause.
 */
function waitForDevImages(options) {
  const { deadline, gh, now, resolve, sleep, source, tree } = options;
  let state = options.missing;
  let started = 0;
  let idle = 0;
  const startBuild = () => {
    console.log(
      `No dev image build is running for ${source}; dispatching one.`
    );
    gh([
      "workflow",
      "run",
      "dev-images.yml",
      "--ref",
      "dev",
      "-f",
      `sha=${source}`,
    ]);
    started += 1;
    idle = 0;
  };
  if (!devBuildRunning(source, gh)) startBuild();
  while (state.absent.length && now() < deadline) {
    console.log(
      `Waiting for ${state.absent.length} dev image(s) of tree ${tree}...`
    );
    sleep();
    state = resolve();
    idle = stillBuilding(source, gh) ? 0 : idle + 1;
    // Twice in a row, so a build that just finished, or was just dispatched
    // and is not listed yet, does not get a second one.
    if (state.absent.length && idle >= 2) {
      if (started >= MAX_DEV_BUILDS) break;
      // Only a dropped build is worth another one: the same commit fails again.
      const ended = lastBuildEnded(source, gh);
      if (ended && ended !== "cancelled") {
        console.log(`The dev image build for ${source} ended with ${ended}.`);
        break;
      }
      startBuild();
    }
  }
  return state;
}

/**
 * staging | production: verified digests for this commit's tree, retagged.
 * `write` gets each tag write, only after every check on every image passed.
 */
export function promote({
  target,
  sha,
  git,
  gh,
  docker,
  owner,
  repository,
  rulesetsAt,
  legacyTag = LEGACY_VERIFIED_TAG,
  waitSeconds = 0,
  sleep = () => undefined,
  now = () => Date.now(),
  write = ({ repo, digest, tags }) => retag(repo, digest, tags, docker),
}) {
  if (target !== "staging" && target !== "production")
    throw new Error("Target must be staging or production");
  const tree = treeOf(sha, git);
  const source = sourceCommit(tree, git);
  // The gate comes from the dev commit being promoted, not from the ref that
  // triggered the promotion.
  const checks = requiredChecks(rulesetsAt(source));
  verifyChecks(source, checks, gh, repository);
  const passed = new Set([source]);
  const sourceTag =
    target === "staging" ? `tree-${tree}` : `${VERIFIED_PREFIX}${tree}`;
  const tags =
    target === "staging"
      ? [`staging-sha-${sha}`, "staging"]
      : [`production-sha-${sha}`];
  const resolve = (tag = sourceTag) => {
    const found = [];
    const absent = [];
    for (const { repo } of imageRepositories(owner, repository)) {
      const digest = digestOf(`${repo}:${tag}`, docker);
      if (digest) found.push({ repo, digest });
      else absent.push(`${repo}:${tag}`);
    }
    return { found, absent };
  };
  let { found: digests, absent: missing } = resolve();
  if (target === "production" && legacyTag && missing.length)
    ({ found: digests, absent: missing } = legacyFallback(
      { found: digests, absent: missing },
      resolve,
      tree
    ));
  if (missing.length && target === "staging") {
    // The dev build for this commit never ran or was dropped: start it, wait.
    ({ found: digests, absent: missing } = waitForDevImages({
      deadline: now() + waitSeconds * 1000,
      gh,
      missing: { found: digests, absent: missing },
      now,
      resolve,
      sleep,
      source,
      tree,
    }));
  }
  if (missing.length)
    throw new Error(
      target === "staging"
        ? `Dev images missing for tree ${tree} after waiting (dev commit ${source}); check the Dev Images runs: ${missing.join(", ")}`
        : `Staging has not deployed and accepted tree ${tree}: ${missing.join(", ")}`
    );
  // Every production promotion, old tag included, needs the newest smoke run green.
  assertNewestSmokeGreen({ target, tree, git, gh });
  for (const { repo, digest } of digests)
    verifyLabels(
      repo,
      digest,
      { git, gh, repository, checks, source, passed },
      docker
    );
  if (target === "staging") refuseMovedStagingTags(digests, sha, docker);
  for (const { repo, digest } of digests) write({ repo, digest, tags });
  return { tree, source, digests };
}

/**
 * staging: records the digests staging deployed for `sha` as the ones
 * production may promote (`staging-journeys-verified-tree-<tree>`). Run only after the
 * staging smoke and journeys passed on that commit (ADR-0081, #3064), so it
 * reads the digests back from the `staging-sha-<sha>` tags the staging
 * promotion wrote instead of taking them from the pipeline run.
 */
export function verifyStaging({
  sha,
  tree,
  docker,
  owner,
  repository,
  write = ({ repo, digest, tags }) => retag(repo, digest, tags, docker),
}) {
  if (!COMMIT.test(sha ?? "")) throw new Error("STAGING_SHA is required");
  if (!TREE.test(tree ?? "")) throw new Error("TREE is required");
  const digests = [];
  const absent = [];
  for (const { repo } of imageRepositories(owner, repository)) {
    const digest = digestOf(`${repo}:staging-sha-${sha}`, docker);
    if (digest) digests.push({ repo, digest });
    else absent.push(`${repo}:staging-sha-${sha}`);
  }
  if (absent.length)
    throw new Error(
      `Staging never promoted commit ${sha}; nothing to verify: ${absent.join(", ")}`
    );
  for (const { repo, digest } of digests)
    write({ repo, digest, tags: [`${VERIFIED_PREFIX}${tree}`] });
  return digests;
}

/**
 * The journeys prove the API serves `sha`, but a deploy that started while they
 * ran can leave the frontends on another commit even when the API replacement
 * was rejected (CodeRabbit finding on #3099). So the gate also requires that no
 * newer Staging Pipeline run exists for the staging branch: the newest run must
 * be for this very commit. A newer run, finished or not, leaves the tree
 * unverified; the next cut verifies its own tree.
 */
export function assertNoNewerDeploy({ sha, gh }) {
  const runs = JSON.parse(
    gh([
      "run",
      "list",
      "--workflow",
      "pipeline-staging.yml",
      "--branch",
      "staging",
      "--limit",
      "1",
      "--json",
      "headSha",
    ])
  );
  if (runs[0]?.headSha !== sha)
    throw new Error(
      `A newer staging deploy (${String(runs[0]?.headSha).slice(0, 9)}) started after ${sha.slice(0, 9)}; the journeys cannot be tied to one commit, so the tree stays unverified`
    );
}

/**
 * Owner cutover, read-only: the package versions that carry an old
 * `staging-verified-tree-*` tag but never reached production (no
 * `production-sha-*`, `staging` or `staging-journeys-verified-tree-*` tag on the same digest). `versions` is
 * [{ id, tags: [string] }]. After the first release that contains the gate,
 * the owner deletes these tags so a tree verified only "by deploy" cannot be
 * promoted by an older release commit that still accepts the old tag.
 */
export function legacyUnreleased(versions) {
  return versions
    .map(({ id, tags }) => ({ id, tags: tags ?? [] }))
    .filter(
      ({ tags }) =>
        tags.some((tag) => tag.startsWith(LEGACY_PREFIX)) &&
        // Never a digest that is current: released, the live staging one, or
        // verified by the journeys (retiring old tags must not touch those).
        !tags.some(
          (tag) =>
            tag.startsWith("production-sha-") ||
            tag === "staging" ||
            tag.startsWith(VERIFIED_PREFIX)
        )
    )
    .map(({ id, tags }) => ({
      id,
      tags: tags.filter((tag) => tag.startsWith(LEGACY_PREFIX)),
    }));
}

/** Parses `repo@sha256:…` lines, the deploy manifest format. */
export function parseDigests(text) {
  return text
    .split(WHITESPACE)
    .filter(Boolean)
    .map((entry) => {
      const at = entry.lastIndexOf("@");
      const repo = entry.slice(0, at);
      const digest = entry.slice(at + 1);
      if (at < 1 || !DIGEST.test(digest))
        throw new Error(`Bad image digest entry: ${entry}`);
      return { repo, digest };
    });
}

export function formatDigests(digests) {
  return digests.map(({ repo, digest }) => `${repo}@${digest}`).join(" ");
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
  const [command, target] = process.argv.slice(2);
  const env = process.env;
  const context = {
    git: run("git"),
    gh: run("gh"),
    docker: run("docker"),
    owner: env.GITHUB_REPOSITORY_OWNER,
    repository: env.GITHUB_REPOSITORY,
  };
  // The tag writes of promote and verified: collected while they check, then
  // run together (retagAll).
  const jobs = [];
  const write = (job) => jobs.push(job);
  const tagEach = (digests, tags) =>
    retagAll(digests.map(({ repo, digest }) => ({ repo, digest, tags })));
  try {
    if (command === "plan") {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      // A manual dispatch builds the commit named in DEV_SHA (or the ref's own).
      if (!event.after) event.after = env.DEV_SHA || env.GITHUB_SHA;
      if (!event.before)
        event.before = context.git(["rev-parse", `${event.after}^`]).trim();
      const result = plan({ ...context, event });
      output({
        sha: event.after,
        tree: result.tree,
        api: String(result.api),
        web: JSON.stringify(result.web),
        reuse: formatDigests(result.reuse),
      });
      summary(
        `Dev images for tree ${result.tree}: build ${[result.api ? "api" : "", ...result.web.map((image) => image.image)].filter(Boolean).join(", ") || "none"}; reuse ${result.reuse.map((entry) => entry.key).join(", ") || "none"}.`
      );
    } else if (command === "reuse") {
      await tagEach(parseDigests(env.REUSE_DIGESTS ?? ""), [
        `tree-${env.TREE}`,
      ]);
    } else if (command === "retag") {
      const [repo, digest, ...tags] = process.argv.slice(3);
      if (!(repo && DIGEST.test(digest ?? "") && tags.length))
        throw new Error(
          "Usage: promote-images.mjs retag <repo> <digest> <tag...>"
        );
      retag(repo, digest, tags, context.docker);
    } else if (command === "promote") {
      const result = promote({
        ...context,
        target,
        sha: env.GITHUB_SHA,
        rulesetsAt: (commit) =>
          JSON.parse(
            context.git(["show", `${commit}:infra/github/rulesets.json`])
          ),
        // Staging waits for the dev build (dispatching it if it never ran);
        // production never waits: staging must already have run.
        waitSeconds:
          target === "staging"
            ? Number(
                env.PROMOTE_WAIT_SECONDS ?? 2700
              ) /* 45 min for a dispatched dev build */
            : 0,
        sleep: () => execFileSync("sleep", ["30"]),
        write,
      });
      await retagAll(jobs);
      output({
        tree: result.tree,
        source: result.source,
        digests: formatDigests(result.digests),
      });
      summary(
        `Promoted tree ${result.tree} (dev commit ${result.source}) to ${target}:\n\n${result.digests.map(({ repo, digest }) => `- \`${repo}@${digest}\``).join("\n")}`
      );
    } else if (command === "verified") {
      assertNoNewerDeploy({ sha: env.STAGING_SHA, gh: context.gh });
      const result = verifyStaging({
        ...context,
        sha: env.STAGING_SHA,
        tree: env.TREE,
        write,
      });
      await retagAll(jobs);
      summary(
        `Staging-verified tree ${env.TREE} (staging commit ${env.STAGING_SHA}):\n\n${result.map(({ repo, digest }) => `- \`${repo}@${digest}\``).join("\n")}`
      );
    } else if (command === "verified-legacy") {
      // Transition release only (LEGACY_VERIFIED_TAG): the old pipeline-staging
      // job, which tags the digests right after the deploy.
      if (!LEGACY_VERIFIED_TAG) throw new Error("The legacy tag is retired");
      if (!TREE.test(env.TREE ?? "")) throw new Error("TREE is required");
      await tagEach(parseDigests(env.DEPLOY_IMAGE_DIGESTS ?? ""), [
        `${LEGACY_PREFIX}${env.TREE}`,
      ]);
    } else if (command === "list-legacy-verified") {
      // Read-only: needs a token that can read packages (the owner's gh login).
      for (const { repo } of imageRepositories(
        env.GITHUB_REPOSITORY_OWNER,
        env.GITHUB_REPOSITORY
      )) {
        const [, owner, name] = repo.split("/");
        const lines = context
          .gh([
            "api",
            "--paginate",
            `/users/${owner}/packages/container/${name}/versions`,
            "--jq",
            ".[] | {id, tags: .metadata.container.tags}",
          ])
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
        for (const { id, tags } of legacyUnreleased(lines))
          console.log(`${name} version ${id}: ${tags.join(" ")}`);
      }
    } else if (command === "publish-release") {
      if (!env.RELEASE_TAG) throw new Error("RELEASE_TAG is required");
      await tagEach(parseDigests(env.DEPLOY_IMAGE_DIGESTS ?? ""), [
        "latest",
        env.RELEASE_TAG,
      ]);
    } else {
      throw new Error(
        "Usage: promote-images.mjs plan|reuse|promote <target>|verified|publish-release|retag"
      );
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
