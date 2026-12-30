// Tests for scripts/agents/worktree-quarantine.mjs (#3980): a real git repository
// and a real worktree in a temp folder, so quarantine and restore are end to end.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultSh, main, parseArgs } from "./factory-health.mjs";
import {
  findEntry,
  purgeQuarantine,
  quarantineStats,
  quarantineWorktree,
  restoreWorktree,
  stripHeavy,
} from "./worktree-quarantine.mjs";
import { defaultGit, run as sweep } from "./worktree-sweep.mjs";

const NOW = new Date("2026-12-21T10:00:00Z");
const DAY = "2026-12-21";
const SEVEN_DAYS = /at least 7/u;
const NOT_OVERWRITING = /already exists/u;
const DIFFERENT_FS = /different filesystem/u;

function git(cwd, ...args) {
  const done = spawnSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "user.email=t@example.test",
      "-c",
      "user.name=t",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { encoding: "utf8" }
  );
  assert.equal(done.status, 0, `git ${args.join(" ")}: ${done.stderr}`);
  return done.stdout.trim();
}

/** A repo with one commit, a worktree on its own branch, and heavy folders in it. */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "quarantine-"));
  const repo = join(base, "main");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "dev");
  writeFileSync(join(repo, "a.txt"), "tracked\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "first");
  const wt = join(base, "worktrees", "task");
  mkdirSync(join(base, "worktrees"));
  git(repo, "worktree", "add", "-q", "-b", "feat/task", wt);
  writeFileSync(join(wt, "b.txt"), "second\n");
  git(wt, "add", "b.txt");
  git(wt, "commit", "-q", "-m", "own commit");
  mkdirSync(join(wt, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(wt, "node_modules", "pkg", "index.js"), "x");
  mkdirSync(join(wt, "apps", "web", ".next"), { recursive: true });
  writeFileSync(join(wt, "apps", "web", ".next", "cache"), "x");
  return { base, repo, wt, root: join(base, "quarantine") };
}

const worktreeList = (repo) => git(repo, "worktree", "list", "--porcelain");

test("quarantine moves the worktree aside, strips heavy folders and writes a manifest", () => {
  const f = fixture();
  try {
    const head = git(f.wt, "rev-parse", "HEAD");
    const done = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      host: "testhost",
      checks: ["merged", "idle"],
      now: NOW,
    });
    assert.equal(done.ok, true);
    assert.equal(done.dest, join(f.root, DAY, "task"));
    assert.equal(existsSync(f.wt), false);
    assert.equal(readFileSync(join(done.dest, "b.txt"), "utf8"), "second\n");
    assert.equal(existsSync(join(done.dest, "node_modules")), false);
    assert.equal(existsSync(join(done.dest, "apps", "web", ".next")), false);
    assert.equal(worktreeList(f.repo).includes(f.wt), false, "git forgot it");
    assert.equal(git(f.repo, "rev-parse", "feat/task"), head, "branch stays");
    const manifest = JSON.parse(
      readFileSync(join(f.root, DAY, "task.manifest.json"), "utf8")
    );
    assert.equal(manifest.originalPath, f.wt);
    assert.equal(manifest.branch, "feat/task");
    assert.equal(manifest.head, head);
    assert.equal(manifest.host, "testhost");
    assert.deepEqual(manifest.checks, ["merged", "idle"]);
    assert.equal(manifest.quarantinedAt, NOW.toISOString());
    const log = readFileSync(join(f.root, "quarantine.log"), "utf8");
    assert.equal(log.trim().split("\n").length, 1);
    assert.ok(log.includes("quarantined task"));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("restore puts the worktree back: git knows it again and the files match", () => {
  const f = fixture();
  try {
    const before = {
      b: readFileSync(join(f.wt, "b.txt"), "utf8"),
      branch: git(f.wt, "rev-parse", "--abbrev-ref", "HEAD"),
      head: git(f.wt, "rev-parse", "HEAD"),
    };
    quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
    });
    assert.equal(worktreeList(f.repo).includes(f.wt), false);
    const back = restoreWorktree({
      name: "task",
      root: f.root,
      repoDir: f.repo,
      worktreeRoots: [join(f.base, "worktrees")],
      git: defaultGit,
      now: NOW,
    });
    assert.equal(back.ok, true, back.why);
    assert.ok(worktreeList(f.repo).includes(`worktree ${f.wt}`));
    assert.equal(readFileSync(join(f.wt, "b.txt"), "utf8"), before.b);
    assert.equal(git(f.wt, "rev-parse", "--abbrev-ref", "HEAD"), before.branch);
    assert.equal(git(f.wt, "rev-parse", "HEAD"), before.head);
    assert.equal(git(f.wt, "status", "--porcelain"), "", "clean after restore");
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
    assert.ok(
      readFileSync(join(f.root, "quarantine.log"), "utf8").includes("restored")
    );
    assert.equal(findEntry(f.root, "task"), null, "entry is spent");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("restore refuses when the original path exists, and for unknown names", () => {
  const f = fixture();
  try {
    quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
    });
    mkdirSync(f.wt);
    const refused = restoreWorktree({
      name: "task",
      root: f.root,
      repoDir: f.repo,
      worktreeRoots: [join(f.base, "worktrees")],
      git: defaultGit,
    });
    assert.equal(refused.ok, false);
    assert.match(refused.why, NOT_OVERWRITING);
    assert.ok(existsSync(join(f.root, DAY, "task", "b.txt")), "left in place");
    const unknown = restoreWorktree({
      name: "../etc",
      root: f.root,
      repoDir: f.repo,
      worktreeRoots: [join(f.base, "worktrees")],
      git: defaultGit,
    });
    assert.equal(unknown.ok, false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a quarantine on another filesystem keeps the worktree and logs why", () => {
  const f = fixture();
  try {
    const done = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
      sameDevice: () => false,
    });
    assert.equal(done.ok, false);
    assert.match(done.why, DIFFERENT_FS);
    assert.ok(existsSync(join(f.wt, "node_modules")), "nothing was touched");
    assert.ok(worktreeList(f.repo).includes(f.wt));
    assert.match(
      readFileSync(join(f.root, "quarantine.log"), "utf8"),
      DIFFERENT_FS
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a failed move leaves the worktree and removes the half-written record", () => {
  const f = fixture();
  try {
    const done = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
      rename: () => {
        throw new Error("EXDEV");
      },
    });
    assert.equal(done.ok, false);
    assert.ok(existsSync(join(f.wt, "b.txt")));
    assert.equal(existsSync(join(f.root, DAY, "task.manifest.json")), false);
    assert.equal(existsSync(join(f.wt, ".quarantine-admin")), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a second quarantine of the same name the same day gets its own entry", () => {
  const f = fixture();
  try {
    const first = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
    });
    git(f.repo, "worktree", "add", "-q", "-b", "feat/again", f.wt);
    const second = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
    });
    assert.equal(first.ok && second.ok, true);
    assert.notEqual(first.dest, second.dest);
    assert.equal(findEntry(f.root, "task").manifest.entry, "task");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("purge removes entries older than the retention window and never under 7 days", () => {
  const root = mkdtempSync(join(tmpdir(), "quarantine-purge-"));
  try {
    for (const day of ["2026-12-01", "2026-12-12", "2026-12-18"]) {
      mkdirSync(join(root, day, "x"), { recursive: true });
      writeFileSync(join(root, day, "x.manifest.json"), "{}");
    }
    const dry = purgeQuarantine({ root, days: 14, now: NOW });
    assert.deepEqual(dry.purged, ["2026-12-01"]);
    assert.ok(existsSync(join(root, "2026-12-01")), "dry run deletes nothing");
    const done = purgeQuarantine({ root, days: 14, now: NOW, apply: true });
    assert.deepEqual(done.purged, ["2026-12-01"]);
    assert.equal(existsSync(join(root, "2026-12-01")), false);
    assert.ok(existsSync(join(root, "2026-12-12")));
    // a window under 7 days is raised to 7: the 18 Dec entry is only 3 days old
    const clamped = purgeQuarantine({ root, days: 1, now: NOW, apply: true });
    assert.equal(clamped.keepDays, 7);
    assert.deepEqual(clamped.purged, ["2026-12-12"]);
    assert.ok(existsSync(join(root, "2026-12-18")));
    assert.ok(
      readFileSync(join(root, "quarantine.log"), "utf8").includes("purged")
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--quarantine-days below 7 is refused and stats count entries and bytes", () => {
  assert.match(parseArgs(["--quarantine-days", "3"]).error, SEVEN_DAYS);
  assert.equal(parseArgs(["--quarantine-days", "7"]).quarantineDays, 7);
  assert.equal(parseArgs([]).quarantineDays, 14);
  const root = mkdtempSync(join(tmpdir(), "quarantine-stats-"));
  try {
    mkdirSync(join(root, DAY, "a"), { recursive: true });
    writeFileSync(join(root, DAY, "a", "f"), "12345");
    writeFileSync(join(root, DAY, "a.manifest.json"), "{}");
    const stats = quarantineStats(root, defaultSh);
    assert.equal(stats.entries, 1);
    assert.ok(stats.bytes >= 5);
    assert.deepEqual(quarantineStats(join(root, "none"), defaultSh), {
      entries: 0,
      bytes: 0,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stripHeavy removes only heavy folders and does not follow symlinks", () => {
  const dir = mkdtempSync(join(tmpdir(), "quarantine-heavy-"));
  const outside = mkdtempSync(join(tmpdir(), "quarantine-outside-"));
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "keep.js"), "x");
    mkdirSync(join(dir, ".venv", "lib"), { recursive: true });
    mkdirSync(join(dir, "pkg", "node_modules"), { recursive: true });
    writeFileSync(join(outside, "precious"), "x");
    spawnSync("ln", ["-s", outside, join(dir, "node_modules")]);
    const removed = stripHeavy(dir);
    assert.equal(removed.length, 2, "the symlink named node_modules is left");
    assert.ok(existsSync(join(dir, "src", "keep.js")));
    assert.ok(existsSync(join(outside, "precious")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("factory-health --restore brings a worktree back from the command line", () => {
  const f = fixture();
  try {
    quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
    });
    const lines = [];
    const code = main(
      [
        "--restore",
        "task",
        "--repo-dir",
        f.repo,
        "--root",
        join(f.base, "worktrees"),
        "--quarantine-root",
        f.root,
        "--log",
        join(f.base, "log"),
      ],
      { out: (l) => lines.push(l), paths: [], host: "h" }
    );
    assert.equal(code, 0, lines.join("\n"));
    assert.ok(existsSync(join(f.wt, "b.txt")));
    assert.ok(lines.some((l) => l.startsWith("restored task")));
    const again = main(
      [
        "--restore",
        "task",
        "--repo-dir",
        f.repo,
        "--root",
        join(f.base, "worktrees"),
        "--quarantine-root",
        f.root,
        "--log",
        join(f.base, "log"),
      ],
      { out: (l) => lines.push(l), paths: [], host: "h" }
    );
    assert.equal(again, 1);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a compiled file changed by hand moves to quarantine and comes back unchanged", () => {
  const f = fixture();
  const compiled = join("dist", "auth", "tokenSchema.js");
  const byHand = "export const tokenSchema = 'changed by hand';\n";
  const roots = [
    "--repo-dir",
    f.repo,
    "--root",
    join(f.base, "worktrees"),
    "--quarantine-root",
    f.root,
  ];
  try {
    writeFileSync(join(f.wt, ".gitignore"), "node_modules\n.next\ndist\n");
    writeFileSync(
      join(f.wt, "package.json"),
      JSON.stringify({ main: "dist/index.js" })
    );
    mkdirSync(join(f.wt, "src", "auth"), { recursive: true });
    writeFileSync(
      join(f.wt, "src", "auth", "tokenSchema.ts"),
      "export const tokenSchema = 'from the source';\n"
    );
    git(f.wt, "add", ".gitignore", "package.json", "src");
    git(f.wt, "commit", "-q", "-m", "package");
    git(f.repo, "merge", "-q", "--no-ff", "-m", "merge", "feat/task");
    git(f.repo, "update-ref", "refs/remotes/origin/dev", "dev");
    // The build output no longer matches its source. The sweep cannot see that.
    mkdirSync(join(f.wt, "dist", "auth"), { recursive: true });
    writeFileSync(join(f.wt, compiled), byHand);

    const lines = [];
    const code = sweep(["--apply", ...roots], {
      base: join(f.base, "worktrees"),
      out: (l) => lines.push(l),
      gate: () => null,
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.ok(
      lines.some((l) => l.startsWith("quarantined task")),
      lines.join("\n")
    );
    assert.equal(existsSync(f.wt), false);
    const { day } = findEntry(f.root, "task");
    assert.equal(
      readFileSync(join(f.root, day, "task", compiled), "utf8"),
      byHand
    );

    const restored = main(
      ["--restore", "task", ...roots, "--log", join(f.base, "log")],
      { out: (l) => lines.push(l), paths: [], host: "h" }
    );
    assert.equal(restored, 0, lines.join("\n"));
    assert.equal(readFileSync(join(f.wt, compiled), "utf8"), byHand);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

const REUSED = /newer worktree reused the name/u;
const NOT_PLAIN = /not a plain folder name|worktrees folder/u;

function quarantineTask(f, name = "task", dir = f.wt) {
  return quarantineWorktree({
    dir,
    name,
    repoDir: f.repo,
    root: f.root,
    git: defaultGit,
    now: NOW,
  });
}

const restoreTask = (f, name = "task") =>
  restoreWorktree({
    name,
    root: f.root,
    repoDir: f.repo,
    worktreeRoots: [join(f.base, "worktrees")],
    git: defaultGit,
    now: NOW,
  });

test("restore refuses when a newer worktree reused the git admin folder, and keeps everything", () => {
  const f = fixture();
  try {
    const done = quarantineTask(f);
    const reused = join(f.base, "elsewhere", "task");
    mkdirSync(join(f.base, "elsewhere"));
    git(f.repo, "worktree", "add", "-q", "-b", "feat/newer", reused);
    const adminOfNew = readFileSync(
      join(f.repo, ".git", "worktrees", "task", "gitdir"),
      "utf8"
    );
    const refused = restoreTask(f);
    assert.equal(refused.ok, false);
    assert.match(refused.why, REUSED);
    assert.ok(existsSync(join(done.dest, ".quarantine-admin", "HEAD")));
    assert.ok(existsSync(join(done.dest, "b.txt")), "entry untouched");
    assert.equal(existsSync(f.wt), false);
    assert.equal(
      readFileSync(join(f.repo, ".git", "worktrees", "task", "gitdir"), "utf8"),
      adminOfNew,
      "the newer worktree keeps its own admin folder"
    );
    assert.ok(worktreeList(f.repo).includes(reused));
    assert.ok(
      existsSync(join(f.root, DAY, "task.manifest.json")),
      "manifest stays so a later restore can work"
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("quarantine removes only its own git admin folder, not other missing worktrees", () => {
  const f = fixture();
  try {
    const other = join(f.base, "worktrees", "other");
    git(f.repo, "worktree", "add", "-q", "-b", "feat/other", other);
    spawnSync("mv", [other, join(f.base, "moved-away-other")]);
    const done = quarantineTask(f);
    assert.equal(done.ok, true);
    assert.equal(existsSync(join(f.repo, ".git", "worktrees", "task")), false);
    assert.ok(
      existsSync(join(f.repo, ".git", "worktrees", "other")),
      "a temporarily missing worktree keeps its git folder"
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("entry names cannot collide with manifests or the admin copy", () => {
  const f = fixture();
  try {
    const first = quarantineTask(f);
    const odd = join(f.base, "worktrees", "task.manifest.json");
    git(f.repo, "worktree", "add", "-q", "-b", "feat/odd", odd);
    const second = quarantineTask(f, "task.manifest.json", odd);
    assert.equal(first.ok && second.ok, true);
    assert.notEqual(second.manifest.entry, "task.manifest.json");
    assert.ok(existsSync(join(first.dest, ".quarantine-admin", "HEAD")));
    assert.ok(existsSync(join(second.dest, ".quarantine-admin", "HEAD")));
    assert.equal(
      JSON.parse(readFileSync(join(f.root, DAY, "task.manifest.json"), "utf8"))
        .originalPath,
      f.wt,
      "the first manifest was not overwritten"
    );
    assert.equal(restoreTask(f).ok, true);
    assert.equal(
      existsSync(join(f.wt, ".quarantine-admin")),
      false,
      "the restored worktree carries no admin copy"
    );
    assert.ok(existsSync(join(second.dest, "a.txt")), "other entry intact");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a manifest cannot point restore outside the worktrees folder or the entry", () => {
  const f = fixture();
  try {
    quarantineTask(f);
    const path = join(f.root, DAY, "task.manifest.json");
    const original = JSON.parse(readFileSync(path, "utf8"));
    const common = join(f.repo, ".git");
    for (const gitDir of [
      join(common, "worktrees", "..", "hooks"),
      join(common, "worktreesX", "task"),
      join(common, "worktrees"),
      join(common, "worktrees", "a", "b"),
    ]) {
      writeFileSync(path, JSON.stringify({ ...original, gitDir }));
      const refused = restoreTask(f);
      assert.equal(refused.ok, false, gitDir);
      assert.match(refused.why, NOT_PLAIN);
    }
    writeFileSync(path, JSON.stringify({ ...original, entry: "../../etc" }));
    assert.equal(restoreTask(f).ok, false);
    assert.ok(existsSync(join(f.root, DAY, "task", "b.txt")));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("purge skips date-shaped folders that are not real dates", () => {
  const root = mkdtempSync(join(tmpdir(), "quarantine-dates-"));
  try {
    for (const day of ["2026-13-45", "2026-02-31", "2000-01-01"])
      mkdirSync(join(root, day, "x"), { recursive: true });
    const done = purgeQuarantine({ root, days: 14, now: NOW, apply: true });
    assert.deepEqual(done.purged, ["2000-01-01"]);
    assert.ok(existsSync(join(root, "2026-13-45", "x")));
    assert.ok(existsSync(join(root, "2026-02-31", "x")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const LOCKED = /locked worktree/u;
const COPIED = /belongs to another path/u;
const ADMIN_EXISTS = /\.quarantine-admin already exists/u;
const MOVE_BACK = /could not move it back/u;
const NOT_UNDER_ROOT = /not an absolute, normalised path under a configured/u;

test("a locked worktree is kept, and unlocking lets it through", () => {
  const f = fixture();
  try {
    git(f.repo, "worktree", "lock", "--reason", "in use", f.wt);
    const done = quarantineTask(f);
    assert.equal(done.ok, false);
    assert.equal(done.keep, true);
    assert.match(done.why, LOCKED);
    assert.ok(existsSync(join(f.wt, "b.txt")), "nothing moved");
    assert.ok(existsSync(join(f.repo, ".git", "worktrees", "task")));
    git(f.repo, "worktree", "unlock", f.wt);
    assert.equal(quarantineTask(f).ok, true);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a cp -r copy of a worktree shares the admin folder and must not delete it", () => {
  const f = fixture();
  try {
    const copy = join(f.base, "worktrees", "task-copy");
    spawnSync("cp", ["-r", f.wt, copy]);
    const done = quarantineTask(f, "task-copy", copy);
    assert.equal(done.ok, false);
    assert.equal(done.keep, true);
    assert.match(done.why, COPIED);
    assert.ok(existsSync(join(copy, "b.txt")), "the copy stays");
    assert.ok(
      existsSync(join(f.repo, ".git", "worktrees", "task", "HEAD")),
      "the original's admin folder is intact"
    );
    assert.ok(worktreeList(f.repo).includes(f.wt));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a worktree that already holds .quarantine-admin is kept", () => {
  const f = fixture();
  try {
    mkdirSync(join(f.wt, ".quarantine-admin"));
    const done = quarantineTask(f);
    assert.equal(done.ok, false);
    assert.match(done.why, ADMIN_EXISTS);
    rmSync(join(f.wt, ".quarantine-admin"), { recursive: true });
    writeFileSync(join(f.wt, ".quarantine-admin"), "tracked");
    git(f.wt, "add", ".quarantine-admin");
    git(f.wt, "commit", "-q", "-m", "oops");
    rmSync(join(f.wt, ".quarantine-admin"));
    const tracked = quarantineTask(f);
    assert.equal(tracked.ok, false, "tracked path counts even if deleted");
    assert.match(tracked.why, ADMIN_EXISTS);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a failed admin copy removes the partial copy and moves the worktree back", () => {
  const f = fixture();
  try {
    const done = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
      copy: (_from, to) => {
        mkdirSync(to);
        writeFileSync(join(to, "half"), "x");
        throw new Error("ENOSPC");
      },
    });
    assert.equal(done.ok, false);
    assert.ok(existsSync(join(f.wt, "b.txt")), "moved back");
    assert.equal(existsSync(join(f.wt, ".quarantine-admin")), false);
    assert.equal(existsSync(join(f.root, DAY, "task.manifest.json")), false);
    assert.ok(existsSync(join(f.repo, ".git", "worktrees", "task", "HEAD")));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("if the move back also fails the error says where the worktree is", () => {
  const f = fixture();
  try {
    let calls = 0;
    const done = quarantineWorktree({
      dir: f.wt,
      name: "task",
      repoDir: f.repo,
      root: f.root,
      git: defaultGit,
      now: NOW,
      rename: (from, to) => {
        calls += 1;
        if (calls > 1) throw new Error("EBUSY");
        renameSync(from, to);
      },
      copy: () => {
        throw new Error("ENOSPC");
      },
    });
    assert.equal(done.ok, false);
    assert.match(done.why, MOVE_BACK);
    assert.ok(done.why.includes(join(f.root, DAY, "task")));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("restore rejects . and .. entry names and original paths outside the worktree roots", () => {
  const f = fixture();
  try {
    quarantineTask(f);
    assert.equal(findEntry(f.root, ".."), null);
    assert.equal(findEntry(f.root, `${DAY}/..`), null);
    const path = join(f.root, DAY, "task.manifest.json");
    const original = JSON.parse(readFileSync(path, "utf8"));
    for (const entry of [".", ".."]) {
      writeFileSync(path, JSON.stringify({ ...original, entry }));
      assert.equal(restoreTask(f).ok, false, entry);
    }
    for (const originalPath of [
      "relative/task",
      join(f.base, "worktrees", "..", "escape", "task"),
      join(f.base, "elsewhere", "task"),
      join(f.base, "worktrees"),
      `${join(f.base, "worktrees")}/`,
    ]) {
      writeFileSync(path, JSON.stringify({ ...original, originalPath }));
      const refused = restoreTask(f);
      assert.equal(refused.ok, false, originalPath);
      assert.match(refused.why, NOT_UNDER_ROOT);
    }
    const noRoots = restoreWorktree({
      name: "task",
      root: f.root,
      repoDir: f.repo,
      git: defaultGit,
    });
    writeFileSync(path, JSON.stringify(original));
    assert.equal(noRoots.ok, false, "no configured root means no restore");
    assert.equal(restoreTask(f).ok, true, "the genuine manifest still works");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});
