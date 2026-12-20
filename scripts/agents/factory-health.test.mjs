// Tests for scripts/agents/factory-health.mjs (#3980). Every external command is
// a fake: nothing here deletes anything or talks to docker, pnpm or gh.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  alertLow,
  formatDisk,
  isLow,
  main,
  parseArgs,
  parseDf,
  staleReports,
} from "./factory-health.mjs";

const GB = 1024 ** 3;
const NEVER = /volume|system prune|-a\b/u;
const UNKNOWN_ARG = /unknown argument/u;
const NEEDS_NUMBER = /number/u;
const DRY_LOG = /dry run on testhost/u;
const UV_LOG = /would run `uv cache prune`/u;
const quiet = () => undefined;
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
    assert.ok(calls.includes("pnpm store prune"));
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
