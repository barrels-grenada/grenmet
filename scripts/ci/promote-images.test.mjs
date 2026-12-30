import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  assertNoNewerDeploy,
  formatDigests,
  imageRepositories,
  LEGACY_PREFIX,
  LEGACY_VERIFIED_TAG,
  legacyUnreleased,
  parseDigests,
  plan,
  promote,
  RETAG_PARALLEL,
  RETAG_READS,
  retag,
  retagAll,
  VERIFIED_PREFIX,
  verifyStaging,
} from "./promote-images.mjs";
import { requiredChecks, sourceCommit } from "./promotion-checks.mjs";
import { webImages } from "./release-scope.mjs";

const TREE = "1".repeat(40);
const PREVIOUS_TREE = "2".repeat(40);
const DEV = "d".repeat(40);
const STAGING = "5".repeat(40);
const BEFORE = "b".repeat(40);
const digest = (n) => `sha256:${String(n).repeat(64).slice(0, 64)}`;
const RULESETS = JSON.parse(
  readFileSync(new URL("../../infra/github/rulesets.json", import.meta.url))
);
const CHECKS = requiredChecks(RULESETS);
const APP_ID = CHECKS[0].appId;
const rulesetsAt = () => RULESETS;
const NO_DEV_COMMIT = /No dev commit has tree/u;
const FAILED_CHECKS = /has no passing run of: Type Check/u;
const CANCELLED_CHECK = /Type Check \(cancelled, probably superseded/u;
const WRONG_APP = /Type Check \(no run by app/u;
const NOT_ANCESTOR = /which is not the promoted dev commit/u;
const FAILED_OLD_CHECKS = /Dev commit a{40} has no passing run/u;
const TREE_MISMATCH = /has a different tree/u;
const LABELS_MISSING = /unknown commit or tree/u;
const UNREADABLE_LABELS = /Cannot read the image labels/u;
const DEV_MISSING = /Dev images missing for tree/u;
const NOT_VERIFIED = /Staging has not deployed and accepted tree/u;
const RETAG_MISMATCH = /resolves to sha256:9+, expected/u;
const NEVER_PROMOTED = /Staging never promoted commit/u;
const NEWER_DEPLOY = /newer staging deploy/u;
const TAG_MOVE = /refusing to move it/u;
const SHA_REQUIRED = /STAGING_SHA is required/u;
const NEWEST_OTHER_RED = /run 2, staging commit 666666666/u;
const NOT_FINISHED = /not finished/u;
const ACTIONS_READ = /^ {6}actions: read/mu;
const RUN_NAME =
  /^run-name: .*format\('Staging Smoke \{0\}', github\.event\.workflow_run\.head_sha\) \}\}$/mu;
const RUN_NAME_MANUAL = /format\('Staging Smoke manual \{0\}', inputs\.sha/u;
const MANUAL_GROUP = /'staging-smoke-manual'/u;
const NEWEST_RED_1 = /run 1, staging commit 555555555.*failure/u;
const EVENT_MAIN = /--event workflow_run --branch main/u;
const VERIFY_JOB_NAME = /^ {4}name: Record staging-verified images$/mu;
const RETAG_NOTHING = /resolves to nothing, expected/u;

const MAIN_HEAD = "d".repeat(40);
const SMOKE_PASS = {
  databaseId: 1,
  displayTitle: `Staging Smoke ${STAGING}`,
  event: "workflow_run",
  headBranch: "main",
  headSha: MAIN_HEAD,
  conclusion: "success",
  updatedAt: "2026-12-09T10:00:00Z",
  url: "https://example.test/run/1",
};

function fakeGit({
  trees = {},
  devLog = `${DEV} ${TREE}\n`,
  diff = "",
  notAncestors = [],
  stagingLog = `${STAGING} ${TREE}\n`,
} = {}) {
  return (args) => {
    if (args[0] === "merge-base") {
      if (notAncestors.includes(args[2])) throw new Error("not an ancestor");
      return "";
    }
    if (args[0] === "rev-parse")
      return `${trees[args[1].replace("^{tree}", "")] ?? TREE}\n`;
    if (args[0] === "log")
      return args.includes("origin/staging") ? stagingLog : devLog;
    if (args[0] === "diff") return diff;
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

/** check-runs as GitHub returns them, plus the workflow-run commands. */
function fakeGh(
  conclusions = {},
  {
    app = APP_ID,
    ended = "cancelled",
    running = "1",
    dispatches,
    failFor = [],
    smokeRuns = [SMOKE_PASS],
    verifyJob = {},
  } = {}
) {
  return (args) => {
    if (args[0] === "run" && args[1] === "view")
      return JSON.stringify({
        jobs: [
          {
            name: "Record staging-verified images",
            conclusion: verifyJob[args[2]] ?? "success",
          },
        ],
      });
    if (args[0] === "run" && args.includes("staging-smoke.yml"))
      return JSON.stringify(smokeRuns);
    if (args[0] === "run" && args.at(-1).includes(".conclusion"))
      return `${ended}\n`;
    if (args[0] === "run")
      return `${typeof running === "function" ? running() : running}\n`;
    if (args[0] === "workflow") {
      dispatches?.push(args.join(" "));
      return "";
    }
    const failing = failFor.some((commit) => args[2].includes(`/${commit}/`));
    return CHECKS.map(
      ({ name }) =>
        `${name}\t${failing ? "failure" : (conclusions[name] ?? "success")}\t${app}`
    ).join("\n");
  };
}

/** A registry: tag → digest; `create` records calls and applies the tags. */
function fakeDocker(
  tags = {},
  { corrupt = false, labels, unreadable = false } = {}
) {
  const calls = [];
  const docker = (args) => {
    calls.push(args.join(" "));
    if (args[2] === "inspect" && args.includes("{{json .Image}}")) {
      if (unreadable) throw new Error("no config");
      const defaults = {
        "gd.barrels.tree": TREE,
        "org.opencontainers.image.revision": DEV,
      };
      // `labels` is one set for every image, or a function of the image ref.
      const label =
        typeof labels === "function" ? labels(args[3]) : (labels ?? defaults);
      return JSON.stringify({ config: { Labels: label } });
    }
    if (args[2] === "inspect") {
      const value = tags[args[3]];
      if (!value) throw new Error("not found");
      return `${value}\n`;
    }
    if (args[2] === "create") {
      const source = args.at(-1);
      const [repo, sourceDigest] = source.split("@");
      for (let i = 3; i < args.length - 1; i += 2)
        tags[args[i + 1]] = corrupt ? `sha256:${"9".repeat(64)}` : sourceDigest;
      assert.ok(repo);
      return "";
    }
    throw new Error(`unexpected docker ${args.join(" ")}`);
  };
  return { docker, calls, tags };
}

const repos = imageRepositories("Marcus100", "Marcus100/grenmet");

function allTagged(tag) {
  return Object.fromEntries(
    repos.map(({ repo }, index) => [`${repo}:${tag}`, digest(index % 9)])
  );
}

test("repositories are lower-case, API first, then every web image", () => {
  assert.equal(repos[0].repo, "ghcr.io/marcus100/grenmet");
  assert.equal(repos.length, webImages.length + 1);
  assert.ok(repos.every(({ repo }) => repo === repo.toLowerCase()));
});

test("required checks come from the dev ruleset snapshot", () => {
  const names = CHECKS.map(({ name }) => name);
  assert.ok(names.includes("CI Success"));
  assert.ok(names.includes("Type Check"));
  assert.ok(CHECKS.every(({ appId }) => Number.isInteger(appId)));
});

test("checks that run only on pull requests never gate a dev commit", () => {
  const dev = RULESETS.find(({ name }) => name === "Protect dev");
  const required = dev.rules
    .find(({ type }) => type === "required_status_checks")
    .parameters.required_status_checks.map(({ context }) => context);
  assert.ok(required.includes("Apply risk tier"));
  assert.ok(!CHECKS.some(({ name }) => name === "Apply risk tier"));
  assert.equal(CHECKS.length, required.length - 1);
});

test("source commit is the newest dev commit with the same tree", () => {
  const git = fakeGit({
    devLog: `${"a".repeat(40)} ${"3".repeat(40)}\n${DEV} ${TREE}\n`,
  });
  assert.equal(sourceCommit(TREE, git), DEV);
  assert.throws(() => sourceCommit("4".repeat(40), git), NO_DEV_COMMIT);
});

test("staging promotes the dev digests for the tree without building", () => {
  const registry = fakeDocker(allTagged(`tree-${TREE}`));
  const result = promote({
    target: "staging",
    sha: STAGING,
    git: fakeGit(),
    gh: fakeGh(),
    docker: registry.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    rulesetsAt,
  });
  assert.equal(result.source, DEV);
  assert.equal(result.digests.length, repos.length);
  for (const { repo, digest: expected } of result.digests) {
    assert.equal(registry.tags[`${repo}:staging-sha-${STAGING}`], expected);
    assert.equal(registry.tags[`${repo}:staging`], expected);
  }
  // Only registry operations: inspect and retag, never a build.
  assert.ok(
    registry.calls.every((call) => call.startsWith("buildx imagetools "))
  );
});

test("promotion refuses a dev commit whose required checks did not pass", () => {
  const registry = fakeDocker(allTagged(`tree-${TREE}`));
  assert.throws(
    () =>
      promote({
        target: "staging",
        sha: STAGING,
        git: fakeGit(),
        gh: fakeGh({ "Type Check": "failure" }),
        docker: registry.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
        rulesetsAt,
      }),
    FAILED_CHECKS
  );
  assert.equal(
    registry.calls.some((call) => call.includes(" create ")),
    false
  );
});

test("staging waits for the dev build, then fails when images stay missing", () => {
  const tags = allTagged(`tree-${TREE}`);
  delete tags[`${repos[3].repo}:tree-${TREE}`];
  const registry = fakeDocker(tags);
  let sleeps = 0;
  assert.throws(
    () =>
      promote({
        target: "staging",
        sha: STAGING,
        git: fakeGit(),
        gh: fakeGh(),
        docker: registry.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
        rulesetsAt,
        waitSeconds: 0,
        sleep: () => {
          sleeps += 1;
        },
      }),
    DEV_MISSING
  );
  assert.equal(
    registry.calls.some((call) => call.includes(" create ")),
    false
  );
  assert.equal(sleeps, 0);
});

test("production promotes only digests staging verified for the tree", () => {
  const verified = fakeDocker(allTagged(`staging-verified-tree-${TREE}`));
  const result = promote({
    target: "production",
    sha: STAGING,
    git: fakeGit(),
    gh: fakeGh(),
    docker: verified.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    rulesetsAt,
  });
  for (const { repo, digest: expected } of result.digests) {
    assert.equal(verified.tags[`${repo}:production-sha-${STAGING}`], expected);
    assert.equal(verified.tags[`${repo}:latest`], undefined);
  }
  const unverified = fakeDocker(allTagged(`tree-${TREE}`));
  assert.throws(
    () =>
      promote({
        target: "production",
        sha: STAGING,
        git: fakeGit(),
        gh: fakeGh(),
        docker: unverified.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
        rulesetsAt,
      }),
    NOT_VERIFIED
  );
});

test("a retag that resolves to another digest fails", () => {
  const registry = fakeDocker(allTagged(`tree-${TREE}`), { corrupt: true });
  assert.throws(
    () =>
      promote({
        target: "staging",
        sha: STAGING,
        git: fakeGit(),
        gh: fakeGh(),
        docker: registry.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
        rulesetsAt,
      }),
    RETAG_MISMATCH
  );
});

test("dev plan builds changed images and reuses the rest by digest", () => {
  const registry = fakeDocker(allTagged(`tree-${PREVIOUS_TREE}`));
  const result = plan({
    event: { before: BEFORE, after: DEV },
    git: fakeGit({
      trees: { [BEFORE]: PREVIOUS_TREE, [DEV]: TREE },
      diff: "apps/web/events/src/app/page.tsx\0",
    }),
    docker: registry.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
  });
  assert.equal(result.tree, TREE);
  assert.equal(result.api, false);
  assert.deepEqual(
    result.web.map((image) => image.image),
    ["web-events"]
  );
  assert.equal(result.reuse.length, repos.length - 1);
  assert.ok(result.reuse.every(({ key }) => key !== "web-events"));
});

test("dev plan builds an image the previous tree lacks", () => {
  const tags = allTagged(`tree-${PREVIOUS_TREE}`);
  delete tags[`ghcr.io/marcus100/grenmet:tree-${PREVIOUS_TREE}`];
  const result = plan({
    event: { before: BEFORE, after: DEV },
    git: fakeGit({
      trees: { [BEFORE]: PREVIOUS_TREE, [DEV]: TREE },
      diff: "docs/readme-only.md\0",
    }),
    docker: fakeDocker(tags).docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
  });
  assert.equal(result.api, true);
  assert.deepEqual(result.web, []);
});

test("dev plan without a trustworthy base builds everything", () => {
  const result = plan({
    event: { before: "0".repeat(40), after: DEV },
    git: fakeGit(),
    docker: fakeDocker({}).docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
  });
  assert.equal(result.api, true);
  assert.equal(result.web.length, webImages.length);
  assert.deepEqual(result.reuse, []);
});

test("deploy digest lists round-trip and reject malformed entries", () => {
  const digests = [{ repo: "ghcr.io/marcus100/grenmet", digest: digest(1) }];
  assert.deepEqual(parseDigests(formatDigests(digests)), digests);
  assert.throws(() => parseDigests("ghcr.io/x:latest"));
});

/** A clock that jumps an hour per read, so waits end immediately. */
function steppingClock() {
  let time = 0;
  return () => {
    time += 3_600_000;
    return time;
  };
}

function stage(overrides = {}) {
  const registry = overrides.registry ?? fakeDocker(allTagged(`tree-${TREE}`));
  return {
    registry,
    run: () =>
      promote({
        target: "staging",
        sha: STAGING,
        git: overrides.extra?.git ?? fakeGit(),
        gh: overrides.gh ?? fakeGh(),
        docker: registry.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
        rulesetsAt: overrides.rulesetsAt ?? rulesetsAt,
        ...overrides.extra,
      }),
  };
}

test("a cancelled required check blocks promotion with a clear message", () => {
  const { run } = stage({ gh: fakeGh({ "Type Check": "cancelled" }) });
  assert.throws(run, CANCELLED_CHECK);
});

test("a check-run reported by another app does not satisfy the gate", () => {
  const { run } = stage({ gh: fakeGh({}, { app: 1 }) });
  assert.throws(run, WRONG_APP);
});

test("the gate is read from the dev commit being promoted", () => {
  const asked = [];
  const { run } = stage({
    rulesetsAt: (commit) => {
      asked.push(commit);
      return RULESETS;
    },
  });
  run();
  assert.deepEqual(asked, [DEV]);
});

const OLD = "a".repeat(40);
const OLD_TREE = "4".repeat(40);
const SIBLING = "c".repeat(40);
const labelSet = (commit, tree) => ({
  "gd.barrels.tree": tree,
  "org.opencontainers.image.revision": commit,
});

/** Promotes with per-image labels: the API image gets `apiLabels`. */
function promoteWith({ apiLabels, otherLabels, git, gh }) {
  const registry = fakeDocker(allTagged(`tree-${TREE}`), {
    labels: (ref) => (ref.startsWith(repos[0].repo) ? apiLabels : otherLabels),
  });
  return {
    registry,
    run: stage({
      registry,
      gh,
      extra: { git: git ?? fakeGit({ trees: { [OLD]: OLD_TREE } }) },
    }).run,
  };
}

test("fresh and reused images are accepted: a reused image names an older passing ancestor", () => {
  const { run } = promoteWith({
    apiLabels: labelSet(DEV, TREE),
    otherLabels: labelSet(OLD, OLD_TREE),
  });
  assert.equal(run().digests.length, repos.length);
});

test("a reused image whose label commit is not an ancestor is refused", () => {
  const registry = promoteWith({
    apiLabels: labelSet(DEV, TREE),
    otherLabels: labelSet(OLD, OLD_TREE),
    git: fakeGit({ trees: { [OLD]: OLD_TREE }, notAncestors: [OLD] }),
  });
  assert.throws(registry.run, NOT_ANCESTOR);
  assert.equal(
    registry.registry.calls.some((call) => call.includes(" create ")),
    false
  );
});

test("a reused image whose label commit never passed the checks is refused", () => {
  const { run } = promoteWith({
    apiLabels: labelSet(DEV, TREE),
    otherLabels: labelSet(OLD, OLD_TREE),
    gh: fakeGh({}, { failFor: [OLD] }),
  });
  assert.throws(run, FAILED_OLD_CHECKS);
});

test("two dev commits with one tree: an image built by the earlier sibling is accepted", () => {
  const { run } = promoteWith({
    apiLabels: labelSet(SIBLING, TREE),
    otherLabels: labelSet(DEV, TREE),
    git: fakeGit({ trees: { [SIBLING]: TREE } }),
  });
  assert.equal(run().digests.length, repos.length);
});

test("a label tree that does not match its commit, or missing labels, are refused", () => {
  const forged = promoteWith({
    apiLabels: labelSet(DEV, "3".repeat(40)),
    otherLabels: labelSet(DEV, TREE),
  });
  assert.throws(forged.run, TREE_MISMATCH);
  const missing = promoteWith({
    apiLabels: {},
    otherLabels: labelSet(DEV, TREE),
  });
  assert.throws(missing.run, LABELS_MISSING);
  const unreadable = fakeDocker(allTagged(`tree-${TREE}`), {
    unreadable: true,
  });
  assert.throws(stage({ registry: unreadable }).run, UNREADABLE_LABELS);
});

test("check results are cached per label commit", () => {
  let lookups = 0;
  const gh = fakeGh();
  const counting = (args) => {
    if (args[0] === "api") lookups += 1;
    return gh(args);
  };
  const { run } = promoteWith({
    apiLabels: labelSet(OLD, OLD_TREE),
    otherLabels: labelSet(OLD, OLD_TREE),
    gh: counting,
  });
  run();
  assert.equal(lookups, 2, "one lookup for the source, one for the old commit");
});

test("missing dev images start a dev build for that commit and wait for it", () => {
  const tags = allTagged(`tree-${TREE}`);
  const held = { ...tags };
  for (const key of Object.keys(tags)) delete tags[key];
  const registry = fakeDocker(tags);
  const dispatches = [];
  let sleeps = 0;
  const { run } = stage({
    registry,
    gh: fakeGh({}, { running: "0", dispatches }),
    extra: {
      waitSeconds: 60,
      sleep: () => {
        sleeps += 1;
        if (sleeps === 2) Object.assign(tags, held);
      },
    },
  });
  const result = run();
  assert.equal(dispatches.length, 1);
  assert.ok(dispatches[0].includes(`sha=${DEV}`));
  assert.equal(result.digests.length, repos.length);
});

test("a dev build already running for the commit is awaited, not duplicated", () => {
  const dispatches = [];
  const { run } = stage({
    registry: fakeDocker({}),
    gh: fakeGh({}, { running: "1", dispatches }),
    extra: {
      waitSeconds: 0,
      now: steppingClock(),
    },
  });
  assert.throws(run, DEV_MISSING);
  assert.equal(dispatches.length, 0);
});

/** Promotes while the dev build shows `states` in turn; images appear at `readyAt`. */
function waitThrough(
  states,
  { ended, readyAt = Number.POSITIVE_INFINITY } = {}
) {
  const tags = allTagged(`tree-${TREE}`);
  const held = { ...tags };
  for (const key of Object.keys(tags)) delete tags[key];
  const dispatches = [];
  let reads = 0;
  let sleeps = 0;
  const { run } = stage({
    registry: fakeDocker(tags),
    gh: fakeGh(
      {},
      {
        dispatches,
        ended,
        running: () => {
          const state = states[Math.min(reads++, states.length - 1)];
          if (state === "error") throw new Error("HTTP 502");
          return state;
        },
      }
    ),
    extra: {
      now: () => sleeps * 30_000,
      sleep: () => {
        sleeps += 1;
        if (sleeps === readyAt) Object.assign(tags, held);
      },
      waitSeconds: 2700,
    },
  });
  return { dispatches, run, sleeps: () => sleeps };
}

test("a dev build that GitHub drops while staging waits for it is started again", async () => {
  const wait = waitThrough(["1", "1", "0", "0", "1"], { readyAt: 8 });
  assert.equal((await wait.run()).digests.length, repos.length);
  assert.equal(wait.dispatches.length, 1);
  assert.ok(wait.dispatches[0].includes(`sha=${DEV}`));
});

test("one look without a build, or one failed look, starts nothing", async () => {
  const wait = waitThrough(["1", "0", "1", "error", "0", "1"], { readyAt: 8 });
  assert.equal((await wait.run()).digests.length, repos.length);
  assert.equal(wait.dispatches.length, 0);
});

test("a dev build that is dropped again and again ends the wait, after three starts", async () => {
  const wait = waitThrough(["0"]);
  await assert.rejects(async () => wait.run(), DEV_MISSING);
  assert.equal(wait.dispatches.length, 3);
  assert.ok(wait.sleeps() < 10, `waited ${wait.sleeps()} times`);
});

test("a dev build that failed is not started again", async () => {
  const wait = waitThrough(["1", "0"], { ended: "failure" });
  await assert.rejects(async () => wait.run(), DEV_MISSING);
  assert.equal(wait.dispatches.length, 0);
  assert.ok(wait.sleeps() < 10, `waited ${wait.sleeps()} times`);
});

test("a dev plan skips images that already exist for the tree", () => {
  const registry = fakeDocker(allTagged(`tree-${TREE}`));
  const result = plan({
    event: { before: BEFORE, after: DEV },
    git: fakeGit({
      trees: { [BEFORE]: PREVIOUS_TREE, [DEV]: TREE },
      diff: "apps/web/events/x.ts\0",
    }),
    docker: registry.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
  });
  assert.equal(result.api, false);
  assert.deepEqual(result.web, []);
  assert.deepEqual(result.reuse, []);
});

test("the running-build check matches both push runs and runs dispatched for the sha", () => {
  const seen = [];
  const gh = fakeGh();
  const { run } = stage({
    registry: fakeDocker({}),
    gh: (args) => {
      if (args[0] === "run") seen.push(args.join(" "));
      return gh(args);
    },
    extra: { waitSeconds: 0, now: steppingClock() },
  });
  assert.throws(run, DEV_MISSING);
  assert.ok(seen[0].includes("headSha,status,displayTitle"));
  assert.ok(seen[0].includes(`.headSha == "${DEV}"`));
  assert.ok(seen[0].includes(`.displayTitle | contains("${DEV}")`));
});

/** A registry stub whose read of the new tag fails the first `misses` times. */
function laggingRegistry(target, misses) {
  let reads = 0;
  const calls = [];
  const docker = (args) => {
    calls.push(args.join(" "));
    if (args[2] === "create") return "";
    reads += 1;
    if (reads <= misses) throw new Error("not found");
    return target;
  };
  return { docker, calls, reads: () => reads };
}

test("a tag the registry cannot read yet is read again until it resolves", () => {
  const target = digest(7);
  const registry = laggingRegistry(target, 2);
  let pauses = 0;
  retag("ghcr.io/o/r", target, ["production-sha-x"], registry.docker, () => {
    pauses += 1;
  });
  assert.equal(registry.reads(), 3);
  assert.equal(pauses, 2);
});

test("a tag that never becomes readable still fails, after the last read", () => {
  const target = digest(7);
  const registry = laggingRegistry(target, RETAG_READS);
  let pauses = 0;
  assert.throws(
    () =>
      retag(
        "ghcr.io/o/r",
        target,
        ["production-sha-x"],
        registry.docker,
        () => {
          pauses += 1;
        }
      ),
    RETAG_NOTHING
  );
  assert.equal(registry.reads(), RETAG_READS);
  assert.equal(pauses, RETAG_READS - 1);
});

test("verifying a staging commit tags the digests it deployed, so production can promote them (#3064)", () => {
  const registry = fakeDocker(allTagged(`staging-sha-${STAGING}`));
  const digests = verifyStaging({
    sha: STAGING,
    tree: TREE,
    docker: registry.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
  });
  assert.equal(digests.length, repos.length);
  for (const { repo, digest: expected } of digests)
    assert.equal(
      registry.tags[`${repo}:staging-journeys-verified-tree-${TREE}`],
      expected
    );
  // Production now finds them; a tree nobody verified stays out of reach.
  const result = promote({
    target: "production",
    sha: STAGING,
    git: fakeGit(),
    gh: fakeGh(),
    docker: registry.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    rulesetsAt,
  });
  assert.equal(result.digests.length, repos.length);
});

test("verifying refuses a commit staging never promoted and tags nothing", () => {
  const partial = allTagged(`staging-sha-${STAGING}`);
  delete partial[`${repos[0].repo}:staging-sha-${STAGING}`];
  const registry = fakeDocker(partial);
  assert.throws(
    () =>
      verifyStaging({
        sha: STAGING,
        tree: TREE,
        docker: registry.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
      }),
    NEVER_PROMOTED
  );
  assert.equal(
    registry.calls.some((call) => call.includes(" create ")),
    false
  );
  assert.throws(
    () =>
      verifyStaging({
        sha: "main",
        tree: TREE,
        docker: registry.docker,
        owner: "Marcus100",
        repository: "Marcus100/grenmet",
      }),
    SHA_REQUIRED
  );
});

function promoteProduction(registry, extra = {}) {
  return promote({
    target: "production",
    sha: STAGING,
    git: fakeGit(),
    gh: fakeGh(),
    docker: registry.docker,
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    rulesetsAt,
    ...extra,
  });
}

test("production takes the journeys-verified tag, and the old tag only in the transition release", () => {
  const journeys = fakeDocker(allTagged(`${VERIFIED_PREFIX}${TREE}`));
  assert.equal(
    promoteProduction(journeys, { legacyTag: false }).digests.length,
    repos.length
  );
  // The old tag (written right after the deploy, before any test) verifies a
  // tree only while the transition switch is on.
  const old = () => fakeDocker(allTagged(`${LEGACY_PREFIX}${TREE}`));
  assert.equal(
    promoteProduction(old(), { legacyTag: true }).digests.length,
    repos.length
  );
  assert.throws(
    () => promoteProduction(old(), { legacyTag: false }),
    NOT_VERIFIED
  );
});

// As `gh run list` reports a workflow_run run: main's branch and head, the
// staging commit only in the title.
const smokeRun = (databaseId, conclusion, updatedAt, staging = STAGING) => ({
  databaseId,
  displayTitle: `Staging Smoke ${staging}`,
  event: "workflow_run",
  headBranch: "main",
  headSha: MAIN_HEAD,
  conclusion,
  updatedAt,
  url: `https://example.test/run/${databaseId}`,
});
const verifiedRegistry = () =>
  fakeDocker(allTagged(`${VERIFIED_PREFIX}${TREE}`));
const promoteWithSmoke = (smokeRuns, git = fakeGit()) =>
  promoteProduction(verifiedRegistry(), {
    legacyTag: false,
    gh: fakeGh({}, { smokeRuns }),
    git,
  });
const NEWEST_RED =
  /newest Staging Smoke run for tree .* \(run 2, staging commit 555555555.*failure/u;
const NO_SMOKE = /No Staging Smoke run found for tree/u;

test("production refuses a tree whose newest smoke run failed after a pass (#3129)", () => {
  assert.throws(
    () =>
      promoteWithSmoke([
        smokeRun(1, "success", "2026-12-09T10:00:00Z"),
        smokeRun(2, "failure", "2026-12-09T11:00:00Z"),
      ]),
    NEWEST_RED
  );
});

test("production accepts a tree whose newest smoke run passed after a fail (#3129)", () => {
  const result = promoteWithSmoke([
    smokeRun(1, "failure", "2026-12-09T10:00:00Z"),
    smokeRun(2, "success", "2026-12-09T11:00:00Z"),
  ]);
  assert.equal(result.digests.length, repos.length);
});

test("two staging commits with one tree use the newest run (#3129)", () => {
  const other = "6".repeat(40);
  const git = fakeGit({
    stagingLog: `${STAGING} ${TREE}\n${other} ${TREE}\n`,
  });
  // The newer run is on the other commit and red; the older pass does not count.
  assert.throws(
    () =>
      promoteWithSmoke(
        [
          smokeRun(1, "success", "2026-12-09T10:00:00Z"),
          smokeRun(2, "failure", "2026-12-09T11:00:00Z", other),
        ],
        git
      ),
    NEWEST_OTHER_RED
  );
  assert.equal(
    promoteWithSmoke(
      [
        smokeRun(1, "failure", "2026-12-09T10:00:00Z"),
        smokeRun(2, "success", "2026-12-09T11:00:00Z", other),
      ],
      git
    ).digests.length,
    repos.length
  );
});

test("runs for other trees are ignored, and no run for this tree refuses (#3129)", () => {
  assert.throws(
    () =>
      promoteWithSmoke([
        smokeRun(1, "success", "2026-12-09T10:00:00Z", BEFORE),
      ]),
    NO_SMOKE
  );
  assert.throws(() => promoteWithSmoke([]), NO_SMOKE);
});

test("a smoke run still in progress is not a pass (#3129)", () => {
  assert.throws(
    () => promoteWithSmoke([smokeRun(1, "", "2026-12-09T10:00:00Z")]),
    NOT_FINISHED
  );
});

const SMOKE_NOT_PASSED = /did not pass smoke and journeys \(.*: skipped\)/u;
const NO_UPDATE_TIME = /no valid update time/u;

test("a failed-deploy run (verify skipped) is not green and hides nothing (#3129)", () => {
  const runs = [
    smokeRun(1, "failure", "2026-12-09T10:00:00Z"),
    smokeRun(2, "success", "2026-12-09T11:00:00Z"),
  ];
  assert.throws(
    () =>
      promoteProduction(verifiedRegistry(), {
        legacyTag: false,
        gh: fakeGh({}, { smokeRuns: runs, verifyJob: { 2: "skipped" } }),
      }),
    SMOKE_NOT_PASSED
  );
});

test("runs from other events or branches are ignored, never counted (#3129)", () => {
  const fakeRed = {
    ...smokeRun(9, "failure", "2026-12-09T12:00:00Z"),
    event: "push",
    headBranch: "attacker",
  };
  const fakeGreen = {
    ...smokeRun(8, "success", "2026-12-09T12:00:00Z"),
    event: "pull_request",
  };
  // A fake red does not block, and a fake green does not rescue a real red.
  assert.equal(
    promoteWithSmoke([smokeRun(1, "success", "2026-12-09T10:00:00Z"), fakeRed])
      .digests.length,
    repos.length
  );
  assert.throws(
    () =>
      promoteWithSmoke([
        smokeRun(1, "failure", "2026-12-09T10:00:00Z"),
        fakeGreen,
      ]),
    NEWEST_RED_1
  );
});

test("the smoke list is restricted to workflow_run runs on main (#3129)", () => {
  const seen = [];
  const gh = fakeGh();
  promoteProduction(verifiedRegistry(), {
    legacyTag: false,
    gh: (args) => {
      if (args.includes("staging-smoke.yml")) seen.push(args.join(" "));
      return gh(args);
    },
  });
  assert.match(seen[0], EVENT_MAIN);
});

test("an invalid update time refuses instead of letting a run win (#3129)", () => {
  assert.throws(
    () =>
      promoteWithSmoke([
        smokeRun(1, "failure", undefined),
        smokeRun(2, "success", "2026-12-09T11:00:00Z"),
      ]),
    NO_UPDATE_TIME
  );
});

test("a run without the staging commit in its title never counts (#3129)", () => {
  const untitled = {
    ...smokeRun(1, "success", "2026-12-09T10:00:00Z"),
    displayTitle: "Staging Smoke",
  };
  assert.throws(() => promoteWithSmoke([untitled]), NO_SMOKE);
  assert.throws(
    () => promoteWithSmoke([{ ...untitled, displayTitle: undefined }]),
    NO_SMOKE
  );
});

test("the old tag of the transition release also needs a green smoke run (#3129)", () => {
  const old = () => fakeDocker(allTagged(`${LEGACY_PREFIX}${TREE}`));
  assert.throws(
    () =>
      promoteProduction(old(), {
        legacyTag: true,
        gh: fakeGh({}, { smokeRuns: [] }),
      }),
    NO_SMOKE
  );
  assert.equal(
    promoteProduction(old(), { legacyTag: true }).digests.length,
    repos.length
  );
});

test("the smoke runs are read with a deep limit (#3129)", () => {
  const seen = [];
  const gh = fakeGh();
  promoteProduction(verifiedRegistry(), {
    legacyTag: false,
    gh: (args) => {
      if (args.includes("staging-smoke.yml")) seen.push(args);
      return gh(args);
    },
  });
  assert.equal(seen.length, 1);
  assert.ok(Number(seen[0][seen[0].indexOf("--limit") + 1]) >= 500);
});

test("staging-smoke names each run for the staging commit it tested (#3129)", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/staging-smoke.yml", import.meta.url),
    "utf8"
  );
  assert.match(workflow, RUN_NAME);
  assert.match(workflow, RUN_NAME_MANUAL);
  assert.match(workflow, MANUAL_GROUP);
  assert.match(workflow, VERIFY_JOB_NAME);
});

test("the production pipeline can read workflow runs (#3129)", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/pipeline-prod.yml", import.meta.url),
    "utf8"
  );
  assert.match(workflow, ACTIONS_READ);
});

test("the old tag cannot fill in for missing journeys-verified images, and a mixed set is refused", () => {
  const mixed = allTagged(`${VERIFIED_PREFIX}${TREE}`);
  delete mixed[`${repos[0].repo}:${VERIFIED_PREFIX}${TREE}`];
  // Some images carry the new tag, and nothing carries the whole old set.
  assert.throws(
    () => promoteProduction(fakeDocker(mixed), { legacyTag: true }),
    NOT_VERIFIED
  );
});

test("the transition switch is on until the follow-up PR retires it", () => {
  assert.equal(typeof LEGACY_VERIFIED_TAG, "boolean");
});

test("the cutover list names old-tagged versions that never reached production", () => {
  const versions = [
    { id: 1, tags: [`${LEGACY_PREFIX}${TREE}`, "staging-sha-abc"] },
    { id: 2, tags: [`${LEGACY_PREFIX}${PREVIOUS_TREE}`, "production-sha-abc"] },
    { id: 3, tags: [`${VERIFIED_PREFIX}${TREE}`] },
    { id: 4, tags: null },
  ];
  assert.deepEqual(legacyUnreleased(versions), [
    { id: 1, tags: [`${LEGACY_PREFIX}${TREE}`] },
  ]);
});

test("a staging deploy that started after the tested commit leaves the tree unverified", () => {
  const latest = (headSha) => () => JSON.stringify([{ headSha }]);
  assertNoNewerDeploy({ sha: STAGING, gh: latest(STAGING) });
  assert.throws(
    () => assertNoNewerDeploy({ sha: STAGING, gh: latest(DEV) }),
    NEWER_DEPLOY
  );
  assert.throws(
    () => assertNoNewerDeploy({ sha: STAGING, gh: () => "[]" }),
    NEWER_DEPLOY
  );
});

test("staging never moves an existing staging-sha tag to another digest", () => {
  const registry = fakeDocker({
    ...allTagged(`tree-${TREE}`),
    ...allTagged(`staging-sha-${STAGING}`),
  });
  // Same digests (a re-run) are fine; a different digest is refused.
  const run = (docker) =>
    promote({
      target: "staging",
      sha: STAGING,
      git: fakeGit(),
      gh: fakeGh(),
      docker,
      owner: "Marcus100",
      repository: "Marcus100/grenmet",
      rulesetsAt,
    });
  run(registry.docker);
  const moved = fakeDocker({
    ...allTagged(`tree-${TREE}`),
    [`${repos[0].repo}:staging-sha-${STAGING}`]: digest(7),
  });
  assert.throws(() => run(moved.docker), TAG_MOVE);
});

const jobs = (count) =>
  Array.from({ length: count }, (_, i) => ({
    repo: `ghcr.io/o/r${i}`,
    digest: digest(i % 9),
    tags: ["staging"],
  }));

test("images are retagged a few at a time, and every one of them", async () => {
  const done = [];
  let running = 0;
  let most = 0;
  await retagAll(jobs(16), {
    start: async ({ repo }) => {
      running += 1;
      most = Math.max(most, running);
      await setTimeout(5);
      running -= 1;
      done.push(repo);
    },
  });
  assert.equal(most, RETAG_PARALLEL);
  assert.deepEqual(
    done.sort(),
    jobs(16)
      .map(({ repo }) => repo)
      .sort()
  );
  await retagAll([]);
});

const TWO_BROKEN = /^r1 broke; r2 broke$/u;

test("a failed retag fails the step: started images finish, no new one starts", async () => {
  const started = [];
  const finished = [];
  await assert.rejects(
    retagAll(jobs(16), {
      parallel: 3,
      start: async ({ repo }) => {
        const name = repo.split("/").at(-1);
        started.push(name);
        if (name !== "r0") throw new Error(`${name} broke`);
        await setTimeout(20);
        finished.push(name);
      },
    }),
    ({ message }) => TWO_BROKEN.test(message)
  );
  assert.deepEqual(started, ["r0", "r1", "r2"]);
  assert.deepEqual(finished, ["r0"]);
});

test("no tag is written until every image has passed its checks", () => {
  const registry = fakeDocker(allTagged(`tree-${TREE}`), {
    // Only the last image has labels that cannot be trusted.
    labels: (reference) =>
      reference.startsWith(`${repos.at(-1).repo}@`)
        ? {}
        : {
            "gd.barrels.tree": TREE,
            "org.opencontainers.image.revision": DEV,
          },
  });
  const written = [];
  const { run } = stage({ registry, extra: { write: (j) => written.push(j) } });
  assert.throws(run, LABELS_MISSING);
  assert.deepEqual(written, []);
  assert.ok(!registry.calls.some((call) => call.includes(" create ")));
});

// The real commands against stand-ins for docker, git and gh. The registry is a
// folder with one file per tag, holding its digest.
const SCRIPT = fileURLToPath(new URL("./promote-images.mjs", import.meta.url));
const slug = (reference) => reference.replaceAll(/[/:]/gu, "_");
const STAND_IN = `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { basename, dirname, join } = require("node:path");
const args = process.argv.slice(2);
const has = (text) => args.some((arg) => arg.includes(text));
const tagFile = (ref) => join(dirname(process.argv[1]), ref.replaceAll(/[/:]/g, "_"));
const say = (text) => process.stdout.write(text + "\\n");
const { TREE, SOURCE, STAGING_SHA, CHECKS, REFUSE } = process.env;
const tools = {
  git() {
    if (args[0] === "rev-parse") say(TREE);
    else if (args[0] === "log") say((has("origin/staging") ? STAGING_SHA : SOURCE) + " " + TREE);
    else if (args[0] === "show") say(readFileSync("infra/github/rulesets.json", "utf8"));
  },
  gh() {
    if (has("pipeline-staging.yml")) say(JSON.stringify([{ headSha: STAGING_SHA }]));
    else say(CHECKS);
  },
  docker() {
    if (args[2] === "create") {
      appendFileSync(tagFile("started-by"), process.ppid + "\\n");
      if (REFUSE && has(REFUSE)) {
        console.error("registry said no");
        process.exit(1);
      }
      args.forEach((arg, i) => {
        if (arg === "--tag") writeFileSync(tagFile(args[i + 1]), args.at(-1).split("@")[1]);
      });
    } else if (has("{{json .Image}}"))
      say(JSON.stringify({ config: { Labels: {
        "gd.barrels.tree": TREE, "org.opencontainers.image.revision": SOURCE } } }));
    else if (existsSync(tagFile(args[3]))) say(readFileSync(tagFile(args[3]), "utf8"));
    else process.exit(1);
  },
};
tools[basename(process.argv[1])]();
`;

/** Runs one command; `tagged` is the tag every image already has. */
function command(args, { env = {}, images = repos, tagged } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "retag-"));
  for (const tool of ["docker", "git", "gh"])
    writeFileSync(join(dir, tool), STAND_IN, { mode: 0o755 });
  const expected = images.map(({ repo }, i) => [repo, digest((i % 8) + 1)]);
  if (tagged)
    for (const [repo, value] of expected)
      writeFileSync(join(dir, slug(`${repo}:${tagged}`)), value);
  const digests = expected.map(([repo, value]) => `${repo}@${value}`).join(" ");
  const run = () =>
    execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GITHUB_OUTPUT: "",
        GITHUB_STEP_SUMMARY: "",
        GITHUB_REPOSITORY_OWNER: "Marcus100",
        GITHUB_REPOSITORY: "Marcus100/grenmet",
        GITHUB_SHA: STAGING,
        STAGING_SHA: STAGING,
        SOURCE: DEV,
        TREE,
        CHECKS: CHECKS.map(({ name }) => `${name}\tsuccess\t${APP_ID}`).join(
          "\n"
        ),
        DEPLOY_IMAGE_DIGESTS: digests,
        REUSE_DIGESTS: digests,
        ...env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
      },
    });
  const assertTagged = (...tags) => {
    for (const [repo, value] of expected)
      for (const tag of tags)
        assert.equal(
          readFileSync(join(dir, slug(`${repo}:${tag}`)), "utf8"),
          value
        );
  };
  // One process per image: retagged in the command itself, they would go one by one.
  const assertParallel = () => {
    const parents = readFileSync(join(dir, "started-by"), "utf8").trim();
    assert.equal(new Set(parents.split("\n")).size, images.length);
  };
  return { run, assertParallel, assertTagged };
}

for (const { args, tagged, writes, env } of [
  {
    args: ["promote", "staging"],
    tagged: `tree-${TREE}`,
    writes: [`staging-sha-${STAGING}`, "staging"],
  },
  {
    args: ["verified"],
    tagged: `staging-sha-${STAGING}`,
    writes: [`${VERIFIED_PREFIX}${TREE}`],
  },
  { args: ["verified-legacy"], writes: [`${LEGACY_PREFIX}${TREE}`] },
  { args: ["reuse"], writes: [`tree-${TREE}`] },
  {
    args: ["publish-release"],
    writes: ["latest", "v9.9.9"],
    env: { RELEASE_TAG: "v9.9.9" },
  },
])
  test(`the ${args.join(" ")} command has written every tag when it ends`, () => {
    const { run, assertParallel, assertTagged } = command(args, {
      env,
      tagged,
    });
    run();
    assertTagged(...writes);
    assertParallel();
  });

const NAMES_IMAGE = /Retagging ghcr\.io\/o\/r3@sha256:4+ failed \(exit 1\)/u;

test("a command fails and names the image when one retag fails", () => {
  const { run } = command(["publish-release"], {
    images: jobs(7),
    env: { RELEASE_TAG: "v9.9.9", REFUSE: "/r3:" },
  });
  assert.throws(run, ({ status, stderr }) => {
    assert.equal(status, 1);
    assert.match(stderr, NAMES_IMAGE);
    assert.ok(stderr.includes("registry said no"));
    return true;
  });
});
