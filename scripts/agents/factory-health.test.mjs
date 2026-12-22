// Tests for scripts/agents/factory-health.mjs (#3980). Every external command is
// a fake: nothing here deletes anything or talks to docker, pnpm or gh.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  activityReason,
  alertLow,
  defaultSh,
  formatDisk,
  isLow,
  main,
  parseArgs,
  parseDf,
  pnpmRunning,
  staleReports,
} from "./factory-health.mjs";
import { makeGate, newestMtime } from "./worktree-activity.mjs";

const GB = 1024 ** 3;
const NEVER = /volume|system prune|-a\b/u;
const UNKNOWN_ARG = /unknown argument/u;
const NEEDS_NUMBER = /number/u;
const DRY_LOG = /dry run on testhost/u;
const UV_LOG = /would run `uv cache prune`/u;
const FILE_RECENT = /file changed recently/u;
const GIT_INDEX = /git index/u;
const SESSION_LOCK = /session lock/u;
const PROC_INSIDE = /process \d+ is running inside/u;
const quiet = () => undefined;
const QUARANTINE_LINE = /^quarantine .*: 1 worktrees, /u;
const QUARANTINE_ALERT = /quarantine: 1 worktrees, .* GB/u;
const LATE_PROCESS = /keep late: active \(process \d+ is running inside\)/u;
const FORMATTED = /5\.0 GB free of 100 GB \(5%\)/u;
const DF =
  "Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/sda1 500000000000 400000000000 100000000000 80% /";

test("parseDf reads total, free and percent", () => {
  const d = parseDf(DF, "/");
  assert.equal(d.totalBytes, 500_000_000_000);
  assert.equal(d.freeBytes, 100_000_000_000);
  assert.equal(d.freePct, 20);
  assert.equal(parseDf("garbage", "/"), null);
});

test("isLow trips on 20 percent or 50 GB, not above both", () => {
  assert.equal(isLow({ freePct: 19.9, freeBytes: 400 * GB }, 20, 50), true);
  assert.equal(isLow({ freePct: 60, freeBytes: 49 * GB }, 20, 50), true);
  assert.equal(isLow({ freePct: 20, freeBytes: 50 * GB }, 20, 50), false);
});

test("parseArgs defaults to a dry run without alerts and rejects bad input", () => {
  const a = parseArgs([], "/home/x");
  assert.equal(a.apply, false);
  assert.equal(a.alert, false);
  assert.equal(a.root, "/home/x/worktrees/grenmet");
  assert.equal(parseArgs(["--apply", "--min-free-gb", "10"]).minFreeGb, 10);
  assert.match(parseArgs(["--wat"]).error, UNKNOWN_ARG);
  assert.match(parseArgs(["--min-free-pct", "x"]).error, NEEDS_NUMBER);
});

function fakeSh(calls, { dfFree = 100_000_000_000 } = {}) {
  return (cmd, args, options) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "df")
      return {
        status: 0,
        stdout: DF.replace("100000000000", String(dfFree)),
        stderr: "",
      };
    if (cmd === "uv" && args[0] === "cache" && args[1] === "dir")
      return { status: 0, stdout: "/uvcache", stderr: "" };
    if (cmd === "du")
      return { status: 0, stdout: `${20 * GB}\t/uvcache`, stderr: "" };
    if (cmd === "gh" && args[1] === "list")
      return { status: 0, stdout: "77", stderr: "" };
    if (cmd === "gh" && args[1] === "view")
      return { status: 0, stdout: "", stderr: "" };
    if (cmd === "gh" && args[1] === "comment")
      calls.push(`BODY ${options?.input}`);
    return { status: 0, stdout: "", stderr: "" };
  };
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "factory-health-"));
  mkdirSync(join(home, "worktrees", "grenmet"), { recursive: true });
  mkdirSync(join(home, "grenmet"), { recursive: true });
  return home;
}

const DELETING =
  /^(rm|docker (image|builder) prune|pnpm store prune|uv cache prune)/u;

test("a dry run deletes and prunes nothing, and logs", () => {
  const home = setup();
  try {
    const calls = [];
    const log = join(home, "log", "cleanup.log");
    const code = main(
      [
        "--root",
        join(home, "worktrees", "grenmet"),
        "--repo-dir",
        join(home, "grenmet"),
        "--log",
        log,
      ],
      { sh: fakeSh(calls), out: quiet, paths: ["/"], host: "testhost" }
    );
    assert.equal(code, 0);
    assert.deepEqual(
      calls.filter((c) => DELETING.test(c)),
      []
    );
    assert.match(readFileSync(log, "utf8"), DRY_LOG);
    assert.match(readFileSync(log, "utf8"), UV_LOG);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("--apply prunes caches and never touches Docker volumes", () => {
  const home = setup();
  try {
    const calls = [];
    main(
      [
        "--apply",
        "--root",
        join(home, "worktrees", "grenmet"),
        "--repo-dir",
        join(home, "grenmet"),
        "--log",
        join(home, "l"),
      ],
      { sh: fakeSh(calls), out: quiet, paths: ["/"], host: "h" }
    );
    assert.equal(calls.includes("pnpm store prune"), false);
    assert.ok(calls.includes("uv cache prune"));
    assert.ok(calls.includes("docker image prune -f"));
    assert.ok(calls.includes("docker builder prune -f --filter until=168h"));
    assert.equal(
      calls.some((c) => NEVER.test(c)),
      false
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a low disk alerts once per day on the factory-landed issue, only with --apply --alert", () => {
  const home = setup();
  try {
    const base = [
      "--root",
      join(home, "worktrees", "grenmet"),
      "--repo-dir",
      join(home, "grenmet"),
      "--log",
      join(home, "l"),
    ];
    const low = { dfFree: 10_000_000_000 };
    const dry = [];
    main([...base, "--alert"], {
      sh: fakeSh(dry, low),
      out: quiet,
      paths: ["/"],
      host: "h",
    });
    assert.equal(
      dry.some((c) => c.startsWith("gh issue comment")),
      false
    );
    const live = [];
    main([...base, "--apply", "--alert"], {
      sh: fakeSh(live, low),
      out: quiet,
      paths: ["/"],
      host: "h",
    });
    assert.ok(live.some((c) => c.startsWith("gh issue comment 77")));
    assert.ok(live.some((c) => c.startsWith("BODY Low disk space: h ")));
    const again = [];
    main([...base, "--apply", "--alert"], {
      sh: fakeSh(again),
      out: quiet,
      paths: ["/"],
      host: "h",
    });
    assert.equal(
      again.some((c) => c.startsWith("gh issue comment")),
      false
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("alertLow does not repeat a comment already posted today", () => {
  const calls = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (args[1] === "list") return { status: 0, stdout: "5", stderr: "" };
    if (args[1] === "view")
      return {
        status: 0,
        stdout: "Low disk space: h 2026-12-20\nmore",
        stderr: "",
      };
    return { status: 0, stdout: "", stderr: "" };
  };
  const disk = {
    path: "/",
    totalBytes: 100 * GB,
    freeBytes: 5 * GB,
    freePct: 5,
  };
  assert.equal(alertLow([disk], { sh, out: quiet }, "h", "2026-12-20"), true);
  assert.equal(
    calls.some((c) => c.includes("issue comment")),
    false
  );
  assert.match(formatDisk(disk), FORMATTED);
});

test("staleReports keeps recent and non-ignored Playwright folders", () => {
  const repo = mkdtempSync(join(tmpdir(), "factory-pw-"));
  try {
    for (const name of ["old-ignored", "old-tracked", "fresh-ignored"]) {
      mkdirSync(join(repo, name, "test-results"), { recursive: true });
    }
    const old = new Date(Date.now() - 30 * 86_400_000);
    for (const name of ["old-ignored", "old-tracked"])
      utimesSync(join(repo, name, "test-results"), old, old);
    const sh = (_c, args) => ({
      status:
        args.at(-1).includes("old-ignored") ||
        args.at(-1).includes("fresh-ignored")
          ? 0
          : 1,
      stdout: "",
      stderr: "",
    });
    assert.deepEqual(staleReports([repo], { sh }), [
      join(repo, "old-ignored", "test-results"),
    ]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// Fix 1: idle checks use real activity, not the folder mtime.
const HOUR = 3_600_000;

function oldRepo(at) {
  const dir = at ?? mkdtempSync(join(tmpdir(), "factory-idle-"));
  const git = (...a) =>
    spawnSync("git", [
      "-C",
      dir,
      "-c",
      "user.email=t@example.test",
      "-c",
      "user.name=t",
      ...a,
    ]);
  git("init", "-q");
  writeFileSync(join(dir, "a.txt"), "a");
  git("add", "a.txt");
  git("commit", "-q", "-m", "x");
  spawnSync("find", [
    dir,
    "-exec",
    "touch",
    "-h",
    "-d",
    "2020-01-01",
    "{}",
    "+",
  ]);
  return dir;
}

test("an old, quiet worktree is idle", () => {
  const dir = oldRepo();
  try {
    assert.equal(activityReason(dir, 2 * HOUR), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a recent git index, untracked file, session lock or process in it makes it active", async () => {
  const dir = oldRepo();
  try {
    writeFileSync(join(dir, "new.txt"), "n"); // untracked and fresh
    assert.match(activityReason(dir, 2 * HOUR), FILE_RECENT);
    rmSync(join(dir, "new.txt"));
    spawnSync("touch", [join(dir, ".git", "index")]);
    assert.match(activityReason(dir, 2 * HOUR), GIT_INDEX);
    spawnSync("touch", ["-d", "2020-01-01", join(dir, ".git", "index")]);
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "session.lock"), "");
    spawnSync("touch", [
      "-d",
      "2020-01-01",
      join(dir, ".claude", "session.lock"),
      join(dir, ".claude"),
    ]);
    assert.match(activityReason(dir, 2 * HOUR), SESSION_LOCK);
    rmSync(join(dir, ".claude"), { recursive: true });
    const sleeper = spawn("sleep", ["30"], { cwd: dir, stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 200));
    try {
      assert.match(activityReason(dir, 2 * HOUR), PROC_INSIDE);
    } finally {
      sleeper.kill();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worktree reported active is skipped by the scheduled sweep", () => {
  const home = setup();
  try {
    mkdirSync(join(home, "worktrees", "grenmet", "busy", ".git"), {
      recursive: true,
    });
    const lines = [];
    const statusCalls = [];
    const sweepGit = (_cwd, args) => {
      const cmd = args.join(" ");
      if (cmd.startsWith("status")) statusCalls.push(cmd);
      if (cmd === "rev-parse HEAD") return { status: 0, stdout: "h" };
      if (cmd === "rev-parse origin/dev") return { status: 0, stdout: "tip" };
      if (cmd.includes("--git-common-dir"))
        return { status: 0, stdout: "/main/.git" };
      if (cmd.startsWith("reflog")) return { status: 0, stdout: "h\nbase" };
      return { status: 0, stdout: "" };
    };
    main(
      [
        "--root",
        join(home, "worktrees", "grenmet"),
        "--repo-dir",
        join(home, "grenmet"),
        "--log",
        join(home, "l"),
      ],
      {
        sh: fakeSh([]),
        out: (l) => lines.push(l),
        paths: ["/"],
        host: "h",
        activity: () => "process 1 is running inside",
        sweepBase: join(home, "worktrees", "grenmet"),
        sweepGit,
      }
    );
    assert.deepEqual(statusCalls, []);
    assert.ok(
      lines.some((l) =>
        l.includes("keep busy: active (process 1 is running inside)")
      )
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Fix 2: pnpm store prune only on request, and never beside another pnpm.
test("pnpm store prune needs --prune-store and no other pnpm process", () => {
  const home = setup();
  try {
    const base = [
      "--apply",
      "--root",
      join(home, "worktrees", "grenmet"),
      "--repo-dir",
      join(home, "grenmet"),
      "--log",
      join(home, "l"),
    ];
    const none = [];
    main(base, { sh: fakeSh(none), out: quiet, paths: ["/"], host: "h" });
    assert.equal(none.includes("pnpm store prune"), false);
    const busy = [];
    main([...base, "--prune-store"], {
      sh: fakeSh(busy),
      out: quiet,
      paths: ["/"],
      host: "h",
      pnpmRunning: () => true,
    });
    assert.equal(busy.includes("pnpm store prune"), false);
    const free = [];
    main([...base, "--prune-store"], {
      sh: fakeSh(free),
      out: quiet,
      paths: ["/"],
      host: "h",
      pnpmRunning: () => false,
    });
    assert.ok(free.includes("pnpm store prune"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("pnpmRunning sees a pnpm process in a fake /proc and ignores others", () => {
  const proc = mkdtempSync(join(tmpdir(), "factory-proc-"));
  try {
    mkdirSync(join(proc, "100"));
    writeFileSync(
      join(proc, "100", "cmdline"),
      "node\0/usr/bin/pnpm\0install\0"
    );
    mkdirSync(join(proc, "200"));
    writeFileSync(join(proc, "200", "cmdline"), "node\0factory-health.mjs\0");
    assert.equal(pnpmRunning(proc, 999), true);
    assert.equal(pnpmRunning(proc, 100), false);
  } finally {
    rmSync(proc, { recursive: true, force: true });
  }
});

test("the scheduled unit never passes --prune-store", () => {
  const unit = readFileSync(
    new URL("./systemd/grenmet-factory-health.service", import.meta.url),
    "utf8"
  );
  assert.equal(unit.includes("--prune-store"), false);
});

// Fix 4: the public alert shows ~, not the home path.
test("formatDisk hides the home path", () => {
  const d = {
    path: homedir(),
    totalBytes: 100 * GB,
    freeBytes: 5 * GB,
    freePct: 5,
  };
  assert.ok(formatDisk(d).startsWith("~:"));
  assert.equal(formatDisk(d).includes(homedir()), false);
});

test("the sweep skips the file scan because git status follows", () => {
  const dir = oldRepo();
  try {
    writeFileSync(join(dir, "new.txt"), "n");
    assert.match(activityReason(dir, 2 * HOUR), FILE_RECENT);
    assert.equal(activityReason(dir, 2 * HOUR, { files: false }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a process that starts after the run-level /proc read stops the removal", () => {
  const home = setup();
  try {
    const root = join(home, "worktrees", "grenmet");
    const wt = join(root, "late");
    mkdirSync(wt);
    oldRepo(wt);
    const calls = [];
    const lines = [];
    // Real git for the idle check, fakes for everything else.
    const fake = fakeSh([]);
    const sh = (cmd, args, options) =>
      cmd === "git" ? defaultSh(cmd, args, options) : fake(cmd, args, options);
    const sweepGit = (_cwd, args) => {
      const cmd = args.join(" ");
      calls.push(cmd);
      if (cmd === "rev-parse HEAD") return { status: 0, stdout: "h" };
      if (cmd === "rev-parse origin/dev") return { status: 0, stdout: "tip" };
      if (cmd.includes("--git-common-dir"))
        return { status: 0, stdout: "/main/.git" };
      if (cmd.startsWith("reflog")) return { status: 0, stdout: "h\nbase" };
      if (cmd.startsWith("status")) {
        // A session starts here: after the gate and /proc read, before removal.
        spawnSync("sh", ["-c", "sleep 20 &"], { cwd: wt, stdio: "ignore" });
        return { status: 0, stdout: "" };
      }
      return { status: 0, stdout: "" };
    };
    main(
      [
        "--apply",
        "--root",
        root,
        "--repo-dir",
        join(home, "grenmet"),
        "--log",
        join(home, "l"),
      ],
      {
        sh,
        out: (l) => lines.push(l),
        paths: ["/"],
        host: "h",
        sweepBase: root,
        sweepGit,
      }
    );
    assert.equal(
      calls.some((c) => c.startsWith("worktree remove")),
      false
    );
    assert.ok(lines.some((l) => LATE_PROCESS.test(l)));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a stat error on a git file counts as active, not idle", () => {
  const dir = oldRepo();
  try {
    assert.equal(
      newestMtime(["/nonexistent/x"], statSync),
      Number.POSITIVE_INFINITY
    );
    const failing = () => {
      throw new Error("EACCES");
    };
    assert.match(activityReason(dir, 2 * HOUR, { stat: failing }), GIT_INDEX);
    rmSync(join(dir, ".git", "logs"), { recursive: true });
    assert.match(activityReason(dir, 2 * HOUR), GIT_INDEX);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the sweep CLI builds the same idle gate and applies it before removing", () => {
  const source = readFileSync(
    new URL("./worktree-sweep.mjs", import.meta.url),
    "utf8"
  );
  assert.ok(source.includes('from "./worktree-activity.mjs"'));
  assert.ok(source.includes("gate: makeGate("));
  assert.equal(typeof makeGate().call, "function");
});

test("the report lists the quarantine size and the alert repeats it without a path", () => {
  const home = setup();
  try {
    const quarantine = join(home, "q");
    mkdirSync(join(quarantine, "2026-12-20", "old"), { recursive: true });
    writeFileSync(join(quarantine, "2026-12-20", "old", "f"), "x");
    const lines = [];
    const calls = [];
    const options = {
      sh: fakeSh(calls, { dfFree: 1 }),
      out: (l) => lines.push(l),
      paths: ["/"],
      host: "h",
    };
    main(
      [
        "--apply",
        "--alert",
        "--root",
        join(home, "worktrees", "grenmet"),
        "--repo-dir",
        join(home, "grenmet"),
        "--quarantine-root",
        quarantine,
        "--log",
        join(home, "l"),
      ],
      options
    );
    assert.ok(lines.some((l) => QUARANTINE_LINE.test(l)));
    const body = calls.find((c) => c.startsWith("BODY"));
    assert.match(body, QUARANTINE_ALERT);
    assert.equal(body.includes(quarantine), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the daily run purges old quarantine entries only with --apply", () => {
  const home = setup();
  try {
    const quarantine = join(home, "q");
    mkdirSync(join(quarantine, "2026-11-01", "old"), { recursive: true });
    const common = [
      "--root",
      join(home, "worktrees", "grenmet"),
      "--repo-dir",
      join(home, "grenmet"),
      "--quarantine-root",
      quarantine,
      "--log",
      join(home, "l"),
    ];
    const lines = [];
    const options = {
      sh: fakeSh([]),
      out: (l) => lines.push(l),
      paths: ["/"],
      host: "h",
      now: Date.parse("2026-12-21T10:00:00Z"),
    };
    main(common, options);
    assert.ok(
      lines.some((l) => l.includes("would purge quarantine 2026-11-01"))
    );
    assert.ok(existsSync(join(quarantine, "2026-11-01")));
    main(["--apply", ...common], options);
    assert.equal(existsSync(join(quarantine, "2026-11-01")), false);
    assert.ok(
      readFileSync(join(quarantine, "quarantine.log"), "utf8").includes(
        "purged 2026-11-01"
      )
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
