import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  beatLock,
  claimLock,
  listLocks,
  prsMentionIssue,
  releaseLock,
  sweepLocks,
} from "./claim-issue.mjs";

const SCRIPT = fileURLToPath(new URL("./claim-issue.mjs", import.meta.url));
const HOUR_MS = 3_600_000;
const HELD_BY_ALPHA = /already claimed \(agent lock for #7 by alpha/u;
const HELD_BY_NEXT = /by next/u;
const BY_SLOW = /by slow/u;
const NO_LOCK = /no lock to release/u;
const KEPT_FOR_OTHER = /kept the lock.*by beta/u;
const NOT_YOURS = /not yours.*by alpha.*stop this work/u;
const REFUSED = /remote refused.*pnpm agents:sweep/u;

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// A bare "origin" plus any number of independent clones, like parallel runners.
function createRemote(t, clones = 1) {
  const root = mkdtempSync(join(tmpdir(), "claim-issue-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const origin = join(root, "origin.git");
  git(root, "init", "--quiet", "--bare", origin);
  const seed = join(root, "seed");
  git(root, "init", "--quiet", seed);
  git(seed, "config", "user.email", "t@example.com");
  git(seed, "config", "user.name", "t");
  writeFileSync(join(seed, "README.md"), "seed\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "seed");
  git(seed, "push", "--quiet", origin, "HEAD:refs/heads/main");
  const workdirs = [];
  for (let i = 0; i < clones; i++) {
    const dir = join(root, `clone-${i}`);
    git(root, "clone", "--quiet", origin, dir);
    workdirs.push(dir);
  }
  return { origin, workdirs };
}

const remoteLocks = (origin) =>
  git(origin, "for-each-ref", "--format=%(refname)", "refs/heads/agent-lock/");

function run(cwd, args) {
  return new Promise((resolve) => {
    // A name in the developer's own environment must not decide a test.
    const { AGENT_NAME: _, ...env } = process.env;
    const child = spawn("node", [SCRIPT, ...args, "--no-label"], { cwd, env });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.on("close", (status) => resolve({ status, stdout }));
  });
}

test("the first claim wins and a second claim is refused with exit code 3", async (t) => {
  const { workdirs } = createRemote(t, 2);
  const first = await run(workdirs[0], ["claim", "7", "--as", "alpha"]);
  const second = await run(workdirs[1], ["claim", "7", "--as", "beta"]);
  assert.equal(first.status, 0);
  assert.equal(second.status, 3);
  assert.match(second.stdout, HELD_BY_ALPHA);
});

test("five simultaneous claimants: exactly one wins", async (t) => {
  const { origin, workdirs } = createRemote(t, 5);
  const results = await Promise.all(
    workdirs.map((dir, i) => run(dir, ["claim", "42", "--as", `runner-${i}`]))
  );
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [0, 3, 3, 3, 3]);
  assert.equal(remoteLocks(origin), "refs/heads/agent-lock/42");
});

test("different issues can be claimed in parallel", async (t) => {
  const { workdirs } = createRemote(t, 2);
  const [a, b] = await Promise.all([
    run(workdirs[0], ["claim", "1", "--as", "alpha"]),
    run(workdirs[1], ["claim", "2", "--as", "beta"]),
  ]);
  assert.deepEqual([a.status, b.status], [0, 0]);
});

test("release frees the issue for the next claimant", async (t) => {
  const { origin, workdirs } = createRemote(t, 2);
  const claimed = await run(workdirs[0], ["claim", "9", "--as", "alpha"]);
  assert.equal(claimed.status, 0);
  const released = await run(workdirs[0], ["release", "9", "--as", "alpha"]);
  assert.equal(released.status, 0);
  assert.equal(remoteLocks(origin), "");
  const next = await run(workdirs[1], ["claim", "9", "--as", "beta"]);
  assert.equal(next.status, 0);
});

test("releasing a lock that does not exist is harmless", async (t) => {
  const { workdirs } = createRemote(t);
  const result = await run(workdirs[0], ["release", "5", "--as", "alpha"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, NO_LOCK);
});

test("a stale lock is taken over, a fresh one is not", (t) => {
  const { workdirs } = createRemote(t, 2);
  const now = Date.now();
  const old = claimLock({
    claimant: "crashed",
    cwd: workdirs[0],
    issue: 11,
    now: now - 24 * HOUR_MS,
  });
  assert.equal(old.claimed, true);

  const takeover = claimLock({
    claimant: "next",
    cwd: workdirs[1],
    issue: 11,
    now,
    staleHours: 12,
    hasOpenPr: () => false,
  });
  assert.deepEqual(takeover, { claimed: true, stolen: true });

  const blocked = claimLock({
    claimant: "third",
    cwd: workdirs[0],
    issue: 11,
    now,
    staleHours: 12,
    hasOpenPr: () => false,
  });
  assert.equal(blocked.claimed, false);
  assert.match(blocked.heldBy, HELD_BY_NEXT);
});

test("a lock under 24 hours old is kept, even with no open PR", (t) => {
  const { workdirs } = createRemote(t, 2);
  const now = Date.now();
  claimLock({
    claimant: "live",
    cwd: workdirs[0],
    issue: 31,
    now: now - 23 * HOUR_MS,
  });
  const result = claimLock({
    claimant: "next",
    cwd: workdirs[1],
    hasOpenPr: () => false,
    issue: 31,
    now,
  });
  assert.equal(result.claimed, false);
});

test("a lock over 24 hours old with no open PR is taken over by default", (t) => {
  const { workdirs } = createRemote(t, 2);
  const now = Date.now();
  claimLock({
    claimant: "crashed",
    cwd: workdirs[0],
    issue: 32,
    now: now - 25 * HOUR_MS,
  });
  const result = claimLock({
    claimant: "next",
    cwd: workdirs[1],
    hasOpenPr: () => false,
    issue: 32,
    now,
  });
  assert.deepEqual(result, { claimed: true, stolen: true });
});

test("a lock over 24 hours old with an open PR is kept", (t) => {
  const { workdirs } = createRemote(t, 2);
  const now = Date.now();
  claimLock({
    claimant: "slow",
    cwd: workdirs[0],
    issue: 33,
    now: now - 30 * HOUR_MS,
  });
  const result = claimLock({
    claimant: "next",
    cwd: workdirs[1],
    hasOpenPr: () => true,
    issue: 33,
    now,
  });
  assert.equal(result.claimed, false);
  assert.match(result.heldBy, BY_SLOW);
});

test("a failing PR check keeps the lock (fail safe)", (t) => {
  const { workdirs } = createRemote(t, 2);
  const now = Date.now();
  claimLock({
    claimant: "old",
    cwd: workdirs[0],
    issue: 34,
    now: now - 30 * HOUR_MS,
  });
  const result = claimLock({
    claimant: "next",
    cwd: workdirs[1],
    hasOpenPr: () => {
      throw new Error("gh down");
    },
    issue: 34,
    now,
  });
  assert.equal(result.claimed, false);
});

test("the library API claims and releases", (t) => {
  const { workdirs } = createRemote(t);
  const cwd = workdirs[0];
  assert.equal(claimLock({ claimant: "a", cwd, issue: 3 }).claimed, true);
  assert.equal(claimLock({ claimant: "b", cwd, issue: 3 }).claimed, false);
  assert.equal(releaseLock({ cwd, issue: 3 }).released, true);
  assert.equal(releaseLock({ cwd, issue: 3 }).released, false);
});

test("bad input is rejected with exit code 2", async (t) => {
  const { workdirs } = createRemote(t);
  assert.equal((await run(workdirs[0], ["claim", "0"])).status, 2);
  assert.equal((await run(workdirs[0], ["claim", "abc"])).status, 2);
  assert.equal((await run(workdirs[0], ["steal", "3"])).status, 2);
});

// A remote that accepts new refs but refuses to delete them, like the proxy in
// a cloud sandbox.
function refuseDeletes(origin) {
  const hook = join(origin, "hooks", "pre-receive");
  writeFileSync(
    hook,
    '#!/bin/sh\nwhile read old new ref; do\n  if [ "$new" = "0000000000000000000000000000000000000000" ]; then exit 1; fi\ndone\n',
    { mode: 0o755 }
  );
}

test("a remote that refuses deletes is reported as refused, not as an absent lock", (t) => {
  const { origin, workdirs } = createRemote(t);
  const cwd = workdirs[0];
  claimLock({ claimant: "cloud", cwd, issue: 8 });
  refuseDeletes(origin);
  const result = releaseLock({ cwd, issue: 8 });
  assert.equal(result.released, false);
  assert.equal(result.reason, "refused");
  assert.equal(releaseLock({ cwd, issue: 99 }).reason, "absent");
});

test("a lock taken over during the release is kept and reported as another run's", (t) => {
  const { origin, workdirs } = createRemote(t, 2);
  const [mine, theirs] = workdirs;
  claimLock({ claimant: "alpha", cwd: mine, issue: 8 });
  claimLock({ claimant: "beta", cwd: theirs, issue: 9 });
  // Runs after git has read the remote's refs and before it deletes the lock.
  writeFileSync(
    join(mine, ".git", "hooks", "pre-push"),
    `#!/bin/sh\ngit -C "${origin}" update-ref refs/heads/agent-lock/8 refs/heads/agent-lock/9\n`,
    { mode: 0o755 }
  );
  const result = releaseLock({ claimant: "alpha", cwd: mine, issue: 8 });
  assert.equal(result.reason, "other");
  assert.deepEqual(listLocks({ cwd: mine }).sort(), [8, 9]);
});

test("the release command tells a maintainer how to clear a refused lock", async (t) => {
  const { origin, workdirs } = createRemote(t);
  claimLock({ claimant: "cloud", cwd: workdirs[0], issue: 8 });
  refuseDeletes(origin);
  const result = await run(workdirs[0], ["release", "8", "--as", "cloud"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, REFUSED);
});

test("sweep deletes the locks of closed issues and keeps open ones", (t) => {
  const { origin, workdirs } = createRemote(t);
  const cwd = workdirs[0];
  for (const issue of [11, 12, 13]) claimLock({ claimant: "a", cwd, issue });
  assert.deepEqual(listLocks({ cwd }).sort(), [11, 12, 13]);

  const closed = new Set([11, 13]);
  const preview = sweepLocks({
    cwd,
    dryRun: true,
    isClosed: (issue) => closed.has(issue),
  });
  assert.deepEqual(preview.swept.sort(), [11, 13]);
  assert.equal(listLocks({ cwd }).length, 3);

  const result = sweepLocks({ cwd, isClosed: (issue) => closed.has(issue) });
  assert.deepEqual(result.swept.sort(), [11, 13]);
  assert.deepEqual(result.kept, [12]);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(remoteLocks(origin).split("\n"), [
    "refs/heads/agent-lock/12",
  ]);
});

test("sweep reports locks it could not delete", (t) => {
  const { origin, workdirs } = createRemote(t);
  const cwd = workdirs[0];
  claimLock({ claimant: "a", cwd, issue: 21 });
  refuseDeletes(origin);
  const result = sweepLocks({ cwd, isClosed: () => true });
  assert.deepEqual(result.failed, [21]);
  assert.deepEqual(result.swept, []);
});

test("prsMentionIssue matches branch, closing reference or whole #N token only", () => {
  const pr = (extra) => ({ body: "", headRefName: "x", title: "t", ...extra });
  assert.equal(prsMentionIssue([pr({ headRefName: "agent/5-fix" })], 5), true);
  assert.equal(
    prsMentionIssue([pr({ closingIssuesReferences: [{ number: 5 }] })], 5),
    true
  );
  assert.equal(prsMentionIssue([pr({ body: "Fixes #5." })], 5), true);
  assert.equal(prsMentionIssue([pr({ body: "Fixes #55" })], 5), false);
  assert.equal(prsMentionIssue([pr({ headRefName: "agent/55-x" })], 5), false);
  assert.equal(prsMentionIssue([], 5), false);
});

test("claimLock without a PR check keeps a stale lock (fails closed)", (t) => {
  const { workdirs } = createRemote(t, 2);
  const now = Date.now();
  claimLock({
    claimant: "old",
    cwd: workdirs[0],
    issue: 35,
    now: now - 48 * HOUR_MS,
  });
  const result = claimLock({
    claimant: "next",
    cwd: workdirs[1],
    issue: 35,
    now,
  });
  assert.equal(result.claimed, false);
});

test("a NaN or negative --stale-hours is rejected with exit code 2", async (t) => {
  const { workdirs } = createRemote(t);
  assert.equal(
    (await run(workdirs[0], ["claim", "6", "--stale-hours", "abc"])).status,
    2
  );
  assert.equal(
    (await run(workdirs[0], ["claim", "6", "--stale-hours", "-1"])).status,
    2
  );
});

const MINUTE = 60_000;

test("a renewed lock is free after 2 silent hours, another keeps 24 hours", (t) => {
  const { workdirs } = createRemote(t, 2);
  const [a, b] = workdirs;
  const start = Date.now();
  const take = (issue, minutes) =>
    claimLock({
      claimant: "beta",
      cwd: b,
      hasOpenPr: () => false,
      issue,
      now: start + minutes * MINUTE,
    });
  for (const issue of [7, 8])
    claimLock({ claimant: "alpha", cwd: a, issue, now: start });
  const later = start + 20 * MINUTE;
  assert.ok(
    beatLock({ claimant: "alpha", cwd: a, issue: 7, now: later }).renewed
  );
  assert.equal(take(7, 139).claimed, false);
  assert.equal(take(7, 141).stolen, true);
  assert.equal(take(8, 141).claimed, false);
});

test("an open PR keeps a silent renewed lock", (t) => {
  const { workdirs } = createRemote(t);
  const lock = { claimant: "alpha", cwd: workdirs[0], issue: 7 };
  claimLock(lock);
  beatLock(lock);
  const now = Date.now() + 5 * HOUR_MS;
  const taken = claimLock({
    ...lock,
    claimant: "beta",
    hasOpenPr: () => true,
    now,
  });
  assert.equal(taken.claimed, false);
});

test("nobody renews a lock that is gone, or that another run holds", (t) => {
  const { workdirs } = createRemote(t, 2);
  const [a, b] = workdirs;
  const alpha = { claimant: "alpha", cwd: a, issue: 7 };
  assert.equal(beatLock(alpha).renewed, false);
  claimLock(alpha);
  assert.equal(beatLock({ claimant: "beta", cwd: b, issue: 7 }).renewed, false);
  assert.equal(beatLock(alpha).renewed, true);
});

test("the beat command renews its own lock and refuses another's", async (t) => {
  const { workdirs } = createRemote(t);
  await run(workdirs[0], ["claim", "7", "--as", "alpha"]);
  assert.equal(
    (await run(workdirs[0], ["beat", "7", "--as", "alpha"])).status,
    0
  );
  const other = await run(workdirs[0], ["beat", "7", "--as", "beta"]);
  assert.equal(other.status, 3);
  assert.match(other.stdout, NOT_YOURS);
  assert.equal((await run(workdirs[0], ["beat", "7"])).status, 2);
});

/** Runs `work` with a git whose pushes arrive but report a failure. */
function withLostPushAnswers(dir, work) {
  const bin = join(dir, "..", "bin");
  mkdirSync(bin);
  const real = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n"${real}" "$@"; code=$?\n[ "$1" = push ] && exit 1\nexit $code\n`,
    { mode: 0o755 }
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    work();
  } finally {
    process.env.PATH = path;
  }
}

test("a claim and a renewal whose answer was lost still count", (t) => {
  const { workdirs } = createRemote(t);
  const lock = { claimant: "alpha", cwd: workdirs[0], issue: 7 };
  withLostPushAnswers(workdirs[0], () => {
    assert.equal(claimLock(lock).claimed, true);
    assert.equal(beatLock(lock).renewed, true);
  });
});

test("release with a name keeps the lock of another run", async (t) => {
  const { origin, workdirs } = createRemote(t);
  await run(workdirs[0], ["claim", "7", "--as", "beta"]);
  const other = await run(workdirs[0], ["release", "7", "--as", "alpha"]);
  assert.match(other.stdout, KEPT_FOR_OTHER);
  assert.notEqual(remoteLocks(origin), "");
  await run(workdirs[0], ["release", "7", "--as", "beta"]);
  assert.equal(remoteLocks(origin), "");
});

test("a release without a name is refused and keeps the lock", async (t) => {
  const { origin, workdirs } = createRemote(t);
  await run(workdirs[0], ["claim", "7", "--as", "beta"]);
  const result = await run(workdirs[0], ["release", "7"]);
  assert.equal(result.status, 2);
  assert.notEqual(remoteLocks(origin), "");
});

test("a link to the issue in the PR body counts as a mention", () => {
  const pr = { body: "See https://github.com/o/r/issues/7." };
  assert.ok(prsMentionIssue([pr], 7));
  assert.ok(!prsMentionIssue([pr], 70));
});
