import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  inspectWorktree,
  manualRoot,
  processDirectories,
  removeWorktree,
  run,
  worktrees,
} from "./worktree-clean.mjs";

function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), "safe-worktree-cleanup-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "repo");
  const allowed = join(root, ".claude/worktrees");
  const path = join(allowed, "agent-finished");
  mkdirSync(allowed, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "config", "user.name", "Cleanup Tests");
  git(root, "config", "user.email", "cleanup@example.com");
  writeFileSync(join(root, ".gitignore"), "node_modules/\n.env*\nprivate/\n");
  writeFileSync(join(root, "readme.md"), "committed source\n");
  git(root, "add", ".gitignore", "readme.md");
  git(root, "commit", "--quiet", "-m", "fixture");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  git(root, "worktree", "add", "--quiet", "-b", "finished", path);
  const entry = () => worktrees(root).find((item) => item.path === path);
  return { parent, root, allowed, path, entry };
}

test("default cleanup is a preview and never removes registered worktrees", (t) => {
  const { root, path } = fixture(t);
  const lines = [];
  assert.equal(
    run([], root, (line) => lines.push(line)),
    0
  );
  assert.equal(JSON.parse(lines[0]).mode, "preview");
  assert.equal(JSON.parse(lines[0]).worktrees.length, 1);
  assert.ok(existsSync(path));
});

test("an explicitly selected merged clean worktree can discard generated dependencies while retaining its branch", (t) => {
  const { root, path, entry } = fixture(t);
  mkdirSync(join(path, "node_modules"));
  writeFileSync(join(path, "node_modules/generated-cache"), "generated");
  assert.equal(inspectWorktree(root, entry(), () => []).eligible, true);
  const result = removeWorktree(root, path, () => []);
  assert.equal(result.removed, true);
  assert.equal(existsSync(path), false);
  assert.equal(
    git(root, "rev-parse", "refs/heads/finished"),
    git(root, "rev-parse", "origin/dev")
  );
});

test("source changes, untracked notes and ignored secrets block removal", (t) => {
  const { root, path, entry } = fixture(t);
  for (const [name, expected] of [
    ["readme.md", "Tracked changes"],
    ["notes.txt", "untracked files"],
    [".env.local", "Ignored data"],
  ]) {
    writeFileSync(join(path, name), "unique material");
    const result = inspectWorktree(root, entry(), () => []);
    assert.equal(result.eligible, false);
    assert.ok(result.reason.includes(expected), result.reason);
    assert.throws(() => removeWorktree(root, path, () => []));
    assert.ok(existsSync(path));
    if (name === "readme.md")
      writeFileSync(join(path, name), "committed source\n");
    else rmSync(join(path, name));
  }
});

test("unmerged commits and locked harness checkouts are preserved", (t) => {
  const { root, path, entry } = fixture(t);
  git(root, "worktree", "lock", "--reason", "active harness", path);
  assert.ok(inspectWorktree(root, entry(), () => []).reason.includes("locked"));
  assert.throws(() => removeWorktree(root, path, () => []));
  git(root, "worktree", "unlock", path);
  git(path, "commit", "--quiet", "--allow-empty", "-m", "unmerged work");
  assert.ok(
    inspectWorktree(root, entry(), () => []).reason.includes(
      "not verified as merged"
    )
  );
  assert.throws(() => removeWorktree(root, path, () => []));
  assert.ok(existsSync(path));
});

test("running processes or an incomplete activity check prevent removal", (t) => {
  const { root, path, entry } = fixture(t);
  assert.ok(
    inspectWorktree(root, entry(), () => [
      join(path, "nested"),
    ]).reason.includes("running process")
  );
  assert.throws(() => removeWorktree(root, path, () => [path]));
  assert.equal(
    inspectWorktree(root, entry(), () => {
      throw new Error("activity check unavailable");
    }).eligible,
    false
  );
  assert.ok(existsSync(path));
});

test("process directory names are preserved literally", (t) => {
  const { parent } = fixture(t);
  const proc = join(parent, "proc");
  mkdirSync(join(proc, "1234"), { recursive: true });
  const cwd = join(parent, "agent (deleted) notes");
  symlinkSync(cwd, join(proc, "1234/cwd"), "dir");
  assert.deepEqual(processDirectories(proc), [cwd]);
});

test("unregistered, external and symlinked paths cannot widen cleanup scope", (t) => {
  const { parent, root, allowed, entry } = fixture(t);
  const external = join(parent, "external");
  git(root, "worktree", "add", "--quiet", "-b", "external", external);
  const record = worktrees(root).find((item) => item.path === external);
  assert.equal(inspectWorktree(root, record, () => []).eligible, false);
  assert.throws(() => removeWorktree(root, external, () => []));
  assert.throws(() =>
    removeWorktree(root, join(allowed, "unregistered"), () => [])
  );
  const link = join(allowed, "agent-link");
  symlinkSync(external, link, "dir");
  assert.equal(
    inspectWorktree(root, { ...entry(), path: link }, () => []).eligible,
    false
  );
  assert.ok(existsSync(external));
});

test("a new commit during inspection aborts removal", (t) => {
  const { root, path } = fixture(t);
  let changed = false;
  assert.throws(
    () =>
      removeWorktree(root, path, () => {
        if (!changed) {
          changed = true;
          git(
            path,
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "concurrent work"
          );
        }
        return [];
      }),
    { message: "Worktree registration changed; inspect it again" }
  );
  assert.ok(existsSync(path));
});

const CANONICAL = /canonical \.claude\/worktrees/u;
const ABSOLUTE = /absolute/u;
const EMPTY = /must not be empty/u;
const SYMLINK = /symlink/u;
const OVERLAP = /outside the main checkout/u;

function manualFixture(t) {
  const base = fixture(t);
  const manual = join(base.parent, "worktrees", "repo");
  const task = join(manual, "finished-task");
  mkdirSync(manual, { recursive: true });
  git(base.root, "worktree", "add", "--quiet", "-b", "manual-task", task);
  return { ...base, manual, task };
}

test("manual worktrees stay out of the default scope", (t) => {
  const { root, task } = manualFixture(t);
  const lines = [];
  run(
    [],
    root,
    (line) => lines.push(line),
    () => []
  );
  const preview = JSON.parse(lines[0]);
  assert.equal(
    preview.worktrees.some((item) => item.path === task),
    false
  );
  assert.throws(
    () =>
      run(
        ["--remove", task],
        root,
        () => undefined,
        () => []
      ),
    { message: CANONICAL }
  );
  assert.ok(existsSync(task));
});

test("an explicit --root previews and removes a merged clean manual worktree, keeping its branch", (t) => {
  const { root, manual, task } = manualFixture(t);
  const lines = [];
  const log = (line) => lines.push(line);
  run(["--root", manual], root, log, () => []);
  const preview = JSON.parse(lines[0]);
  assert.equal(preview.root, manual);
  assert.deepEqual(
    preview.worktrees.map((item) => [item.path, item.eligible]),
    [[task, true]]
  );
  run(["--root", manual, "--remove", task], root, log, () => []);
  assert.equal(JSON.parse(lines[1]).removed, true);
  assert.equal(existsSync(task), false);
  assert.equal(
    git(root, "rev-parse", "refs/heads/manual-task"),
    git(root, "rev-parse", "origin/dev")
  );
});

test("a manual root keeps every fail-closed check", (t) => {
  const { root, manual, task } = manualFixture(t);
  const options = { allowed: manualRoot(root, manual) };
  const entry = () => worktrees(root).find((item) => item.path === task);
  writeFileSync(join(task, ".env.local"), "unique material");
  assert.ok(
    inspectWorktree(root, entry(), () => [], options).reason.includes(
      "Ignored data"
    )
  );
  rmSync(join(task, ".env.local"));
  git(task, "commit", "--quiet", "--allow-empty", "-m", "unmerged work");
  assert.ok(
    inspectWorktree(root, entry(), () => [], options).reason.includes(
      "not verified as merged"
    )
  );
  assert.throws(() => removeWorktree(root, task, () => [], options));
  assert.ok(existsSync(task));
});

test("a manual root cannot be relative, a symlink, or overlap the main checkout", (t) => {
  const { parent, root, allowed, manual } = manualFixture(t);
  const link = join(parent, "manual-link");
  symlinkSync(manual, link, "dir");
  for (const [candidate, message] of [
    ["worktrees/repo", ABSOLUTE],
    [link, SYMLINK],
    [root, OVERLAP],
    [allowed, OVERLAP],
    [parent, OVERLAP],
  ])
    assert.throws(() => manualRoot(root, candidate), { message });
  assert.throws(() => run(["--root", parent], root, () => undefined), {
    message: OVERLAP,
  });
  assert.throws(() => run(["--root", ""], root, () => undefined), {
    message: EMPTY,
  });
  assert.throws(
    () => run(["--root", "", "--remove", manual], root, () => undefined),
    { message: EMPTY }
  );
});

// ---- --merged cleanup (#2402) ----
import {
  cleanOne,
  cleanupAfterMerge,
  deviceName,
  judgeMerged,
  sweepMerged,
} from "./worktree-clean.mjs";

function mergedFixture(t, { pulls } = {}) {
  const parent = mkdtempSync(join(tmpdir(), "merged-cleanup-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "repo");
  mkdirSync(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "config", "user.name", "Cleanup Tests");
  git(root, "config", "user.email", "cleanup@example.com");
  writeFileSync(join(root, ".gitignore"), "node_modules/\n.env*\nprivate/\n");
  writeFileSync(join(root, "readme.md"), "base\n");
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "base");
  const path = join(parent, "task");
  git(root, "worktree", "add", "--quiet", "-b", "task", path);
  writeFileSync(join(path, "work.md"), "work\n");
  git(path, "add", "work.md");
  git(path, "commit", "--quiet", "-m", "work");
  const head = git(path, "rev-parse", "HEAD");
  // Merge into main and origin/dev as GitHub would.
  git(root, "merge", "--quiet", "--no-ff", "-m", "merge", "task");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  const list = pulls ?? [{ number: 1, state: "MERGED", headRefOid: head }];
  const gh = () => ({ status: 0, stdout: JSON.stringify(list) });
  const entry = () => worktrees(root).find((item) => item.path === path);
  const options = { gh, directories: () => [], repo: "o/r" };
  return { root, path, entry, options, head };
}

test("merged and clean: worktree and branch are removed", (t) => {
  const f = mergedFixture(t);
  assert.equal(judgeMerged(f.root, f.entry(), f.options).remove, true);
  const result = cleanOne(f.root, f.entry(), f.options);
  assert.equal(result.removed, true);
  assert.ok(result.line.startsWith("removed "));
  assert.ok(result.line.endsWith(" and branch task"));
  assert.ok(!existsSync(f.path));
  assert.equal(git(f.root, "branch", "--list", "task"), "");
});

test("preview (apply false) removes nothing", (t) => {
  const f = mergedFixture(t);
  const lines = [];
  sweepMerged(f.root, (l) => lines.push(l), {
    ...f.options,
    apply: false,
    minAgeMs: 0,
    roots: [join(f.path, "..")],
  });
  assert.ok(existsSync(f.path));
  assert.ok(lines.some((l) => l.startsWith("would remove")));
});

test("unmerged branch is kept", (t) => {
  const f = mergedFixture(t);
  writeFileSync(join(f.path, "more.md"), "x\n");
  git(f.path, "add", "more.md");
  git(f.path, "commit", "--quiet", "-m", "more");
  const verdict = judgeMerged(f.root, f.entry(), f.options);
  assert.equal(verdict.remove, false);
  assert.ok(String(verdict.reason).includes("not in origin/dev"));
});

test("dirty worktree is kept", (t) => {
  const f = mergedFixture(t);
  writeFileSync(join(f.path, "scratch.txt"), "x\n");
  const verdict = judgeMerged(f.root, f.entry(), f.options);
  assert.equal(verdict.remove, false);
  assert.ok(existsSync(f.path));
});

test(".env present is kept", (t) => {
  const f = mergedFixture(t);
  writeFileSync(join(f.path, ".env.local"), "TOKEN=x\n");
  const verdict = judgeMerged(f.root, f.entry(), f.options);
  assert.equal(verdict.remove, false);
  assert.ok(String(verdict.reason).includes("credential-looking"));
});

test("main checkout is never removed", (t) => {
  const f = mergedFixture(t);
  const main = worktrees(f.root).find((item) => item.path === f.root);
  const verdict = judgeMerged(f.root, main, f.options);
  assert.equal(verdict.remove, false);
  assert.ok(String(verdict.reason).includes("main checkout"));
});

test("open pull request, unmerged PR tip or GitHub failure keeps it", (t) => {
  const open = mergedFixture(t, {
    pulls: [{ number: 2, state: "OPEN", headRefOid: "x" }],
  });
  assert.ok(
    String(judgeMerged(open.root, open.entry(), open.options).reason).includes(
      "open pull request"
    )
  );
  const none = mergedFixture(t, { pulls: [] });
  assert.ok(
    String(judgeMerged(none.root, none.entry(), none.options).reason).includes(
      "no merged pull request"
    )
  );
  const down = mergedFixture(t);
  const reason = judgeMerged(down.root, down.entry(), {
    ...down.options,
    gh: () => ({ status: 1, stdout: "" }),
  }).reason;
  assert.ok(String(reason).includes("could not read pull requests"));
});

test("a stash on the branch or a process in the worktree keeps it", (t) => {
  const f = mergedFixture(t);
  assert.ok(
    String(
      judgeMerged(f.root, f.entry(), {
        ...f.options,
        directories: () => [join(f.path, "sub")],
      }).reason
    ).includes("running process")
  );
  writeFileSync(join(f.path, "work.md"), "changed\n");
  git(f.path, "stash", "push", "--quiet");
  assert.ok(
    String(judgeMerged(f.root, f.entry(), f.options).reason).includes("stash")
  );
});

test("post-merge cleanup keeps a recent worktree and one outside the managed folders", (t) => {
  const f = mergedFixture(t);
  const gh = (args) =>
    args[1] === "view"
      ? { status: 0, stdout: JSON.stringify({ headRefName: "task" }) }
      : f.options.gh(args);
  const options = { ...f.options, gh, checkout: f.root };
  assert.ok(
    cleanupAfterMerge(1, options).includes("outside the managed worktree")
  );
  const roots = [join(f.path, "..")];
  assert.ok(
    cleanupAfterMerge(1, { ...options, roots }).includes("recently active")
  );
  assert.ok(existsSync(f.path));
});

test("cleanupAfterMerge finds the PR branch and never throws", (t) => {
  const f = mergedFixture(t);
  const gh = (args) =>
    args[1] === "view"
      ? { status: 0, stdout: JSON.stringify({ headRefName: "task" }) }
      : f.options.gh(args);
  const line = cleanupAfterMerge(1, {
    ...f.options,
    gh,
    checkout: f.root,
    minAgeMs: 0,
    roots: [join(f.path, "..")],
  });
  assert.ok(line.startsWith("worktree cleanup: removed "));
  assert.ok(line.endsWith(" and branch task"));
  const failed = cleanupAfterMerge(1, {
    ...f.options,
    gh,
    checkout: "/nonexistent-dir",
  });
  assert.ok(failed.startsWith("worktree cleanup: kept, "));
});

test("a stash made with push -m (On <branch>:) keeps the worktree", (t) => {
  const f = mergedFixture(t);
  writeFileSync(join(f.path, "work.md"), "changed\n");
  git(f.path, "stash", "push", "--quiet", "-m", "x");
  assert.ok(judgeMerged(f.root, f.entry(), f.options).reason.includes("stash"));
});

test("an unreadable process directory keeps the worktree", (t) => {
  const f = mergedFixture(t);
  const verdict = judgeMerged(f.root, f.entry(), {
    ...f.options,
    directories: () => {
      throw new Error("denied");
    },
  });
  assert.equal(verdict.remove, false);
  assert.equal(verdict.reason, "process not inspectable");
});

test("sweep keeps recently active and locked worktrees and skips other roots", (t) => {
  const f = mergedFixture(t);
  const parent = join(f.path, "..");
  const lines = [];
  sweepMerged(f.root, (l) => lines.push(l), {
    ...f.options,
    apply: false,
    roots: [parent],
  });
  assert.ok(lines.some((l) => l.includes("recently active")));
  const outside = [];
  sweepMerged(f.root, (l) => outside.push(l), {
    ...f.options,
    apply: false,
    roots: [join(parent, "elsewhere")],
  });
  assert.ok(!outside.some((l) => l.includes(f.path)));
  const old = [];
  sweepMerged(f.root, (l) => old.push(l), {
    ...f.options,
    apply: false,
    minAgeMs: 0,
    roots: [parent],
  });
  assert.ok(old.some((l) => l.startsWith("would remove")));
  git(f.root, "worktree", "lock", f.path);
  const locked = [];
  sweepMerged(f.root, (l) => locked.push(l), {
    ...f.options,
    apply: false,
    minAgeMs: 0,
    roots: [parent],
  });
  assert.ok(locked.some((l) => l.includes("worktree is locked")));
});

const CANNOT_VERIFY = /Cannot verify/u;
// ---- uninspectable processes (#2402) ----
function fakeProc(t, { theirs, cgroup = "0::/system.slice/docker-x.scope" }) {
  const parent = mkdtempSync(join(tmpdir(), "fake-proc-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const target = join(parent, "worktree");
  mkdirSync(target);
  const dev = deviceName(statSync(target, { bigint: true }).dev);
  const proc = join(parent, "proc");
  mkdirSync(join(proc, "self"), { recursive: true });
  mkdirSync(join(proc, "4242"));
  writeFileSync(
    join(proc, "self/mountinfo"),
    `10 1 ${dev} / / rw - ext4 /dev/x rw\n`
  );
  writeFileSync(join(proc, "4242/mountinfo"), theirs(dev));
  writeFileSync(join(proc, "4242/cgroup"), `${cgroup}\n`);
  const denied = () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  return { proc, target, denied };
}

test("an unreadable process in the same mount namespace keeps the worktree", (t) => {
  const f = fakeProc(t, {
    theirs: (dev) => `10 1 ${dev} / / rw - ext4 /dev/x rw\n`,
  });
  assert.throws(
    () => processDirectories(f.proc, { target: f.target, read: f.denied }),
    CANNOT_VERIFY
  );
});

test("an unreadable process in another namespace is excused unless it can see the worktree", (t) => {
  const apart = fakeProc(t, {
    theirs: (dev) =>
      `500 1 0:99 / / rw - overlay o rw\n501 500 ${dev} /elsewhere /app rw - ext4 /dev/x rw\n`,
  });
  assert.deepEqual(
    processDirectories(apart.proc, {
      target: apart.target,
      read: apart.denied,
    }),
    []
  );
  const sees = fakeProc(t, {
    theirs: (dev) =>
      `500 1 0:99 / / rw - overlay o rw\n501 500 ${dev} / /host rw - ext4 /dev/x rw\n`,
  });
  assert.throws(
    () =>
      processDirectories(sees.proc, { target: sees.target, read: sees.denied }),
    CANNOT_VERIFY
  );
  // Without a target nothing can be proven.
  assert.throws(
    () => processDirectories(apart.proc, { read: apart.denied }),
    CANNOT_VERIFY
  );
});

test("the systemd user manager is excused by its cgroup", (t) => {
  const f = fakeProc(t, {
    theirs: (dev) => `10 1 ${dev} / / rw - ext4 /dev/x rw\n`,
    cgroup: "0::/user.slice/user-1000.slice/user@1000.service/init.scope",
  });
  assert.deepEqual(
    processDirectories(f.proc, { target: f.target, read: f.denied }),
    []
  );
});
