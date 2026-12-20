import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { blockingFiles, judge, parseArgs, run } from "./worktree-sweep.mjs";

const TIP = "tip";

/** Fake git keyed by worktree name. */
function fakeGit(state, calls) {
  return (cwd, args) => {
    calls.push([cwd, ...args]);
    const name = cwd.split("/").pop();
    const wt =
      state[name] ??
      state[(args[2] ?? "").split("/").pop()] ??
      Object.values(state).find((w) => w.head === args[2]);
    const cmd = args.join(" ");
    if (cmd === "fetch -q origin dev") return { status: 0, stdout: "" };
    if (cmd === "rev-parse origin/dev") return { status: 0, stdout: TIP };
    if (cmd.includes("--git-common-dir"))
      return { status: 0, stdout: wt?.foreign ? "/other/.git" : "/main/.git" };
    if (cmd.startsWith("reflog"))
      return { status: 0, stdout: `${wt.head}\n${wt.created ?? "base"}` };
    if (cmd === "rev-parse HEAD") return { status: 0, stdout: wt.head };
    if (cmd.startsWith("status"))
      return { status: 0, stdout: wt.status ?? (wt.dirty ? " M file" : "") };
    if (cmd.startsWith("merge-base"))
      return { status: wt.merged ? 0 : 1, stdout: "" };
    if (cmd.startsWith("worktree remove"))
      return { status: wt.refuse ? 1 : 0, stdout: "" };
    return { status: 1, stdout: "" };
  };
}

function setup(names) {
  const base = mkdtempSync(join(tmpdir(), "sweep-"));
  const root = join(base, "wt");
  mkdirSync(root);
  for (const n of [...names, "claude-managed"]) {
    mkdirSync(join(root, n), { recursive: true });
    if (n !== "claude-managed") mkdirSync(join(root, n, ".git"));
  }
  return root;
}
const baseOf = (root) => join(root, "..");

const STATE = {
  dirty: { dirty: true, head: "a", merged: true },
  gone: { head: "b", merged: true },
  open: { head: "c", merged: false },
  fresh: { head: TIP, merged: true },
  unused: { head: "e", created: "e", merged: true },
  envfile: {
    head: "f",
    merged: true,
    status: "!! .env.local\n!! node_modules/",
  },
  generated: {
    head: "g",
    merged: true,
    status: "!! node_modules/\n!! apps/web/x/.next/",
  },
  foreign: { head: "h", merged: true, foreign: true },
  stuck: { head: "d", merged: true, refuse: true },
};

test("dry run removes nothing and says why each is kept", () => {
  const root = setup(Object.keys(STATE));
  const calls = [];
  const lines = [];
  assert.equal(
    run(["--root", root, "--repo-dir", root], {
      base: baseOf(root),
      git: fakeGit(STATE, calls),
      out: (l) => lines.push(l),
    }),
    0
  );
  assert.ok(
    lines.includes(
      "would remove gone: merged into origin/dev, no tracked changes"
    )
  );
  assert.ok(
    lines.some((l) =>
      l.startsWith("keep dirty: has changed, untracked or ignored files")
    )
  );
  assert.ok(lines.some((l) => l.startsWith("keep open: HEAD not merged")));
  assert.ok(
    lines.some((l) => l.startsWith("keep fresh: no commits of its own"))
  );
  assert.ok(
    lines.some((l) => l.startsWith("keep unused: no commits of its own"))
  );
  assert.ok(
    lines.some((l) => l.startsWith("keep envfile:") && l.includes(".env.local"))
  );
  assert.ok(
    lines.some((l) => l.startsWith("keep foreign: gitdir does not belong"))
  );
  assert.ok(!lines.some((l) => l.includes("claude-managed")));
  assert.ok(!calls.some((c) => c.includes("remove")));
});

test("--apply removes only merged clean worktrees and never forces", () => {
  const root = setup(Object.keys(STATE));
  const calls = [];
  const lines = [];
  assert.equal(
    run(["--apply", "--root", root, "--repo-dir", root], {
      base: baseOf(root),
      git: fakeGit(STATE, calls),
      out: (l) => lines.push(l),
    }),
    1
  );
  const removes = calls.filter((c) => c.includes("remove"));
  assert.equal(removes.length, 3);
  for (const r of removes)
    assert.ok(!r.some((a) => a.includes("force") || a === "-f"));
  assert.ok(lines.includes("removed gone"));
  assert.ok(lines.includes("removed generated"));
  assert.ok(lines.some((l) => l.startsWith("keep stuck: git refused")));
});

test("judge and parseArgs", () => {
  assert.equal(judge(fakeGit(STATE, []), "/m", "/x/gone").remove, true);
  assert.ok(parseArgs(["--bogus"]).error);
  assert.equal(parseArgs([]).apply, false);
});

test("--root outside the allowed base is refused", () => {
  const root = setup(["gone"]);
  const other = mkdtempSync(join(tmpdir(), "elsewhere-"));
  assert.equal(
    run(["--root", other, "--repo-dir", root], {
      base: root,
      git: fakeGit(STATE, []),
      out: () => undefined,
    }),
    2
  );
});

test("ignored files under a private folder block removal, even inside generated folders", () => {
  assert.deepEqual(blockingFiles("!! node_modules/\n!! .next/cache/x"), []);
  for (const path of [
    "private/notes.txt",
    "dist/private/key.txt",
    "coverage/a/private/b",
    "apps/x/private/",
  ]) {
    assert.equal(blockingFiles(`!! ${path}`).length, 1, path);
  }
});
