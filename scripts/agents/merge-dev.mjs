#!/usr/bin/env node
// Merge origin/dev into the current task branch (never rebase, never force).
// When the only conflicts are generated files, take dev's side, regenerate them
// with the repo's own commands and finish the merge. Any hand-written conflict
// leaves the merge in progress and exits 1. Two Alembic heads where exactly one
// head file was added on this branch are fixed by re-pointing that file onto
// dev's head (any other two-head shape is reported, never edited). When the
// merge changed the API client, its built files are made again. Usage:
// node scripts/agents/merge-dev.mjs [--base origin/dev]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const API_DIR = "apps/api/fastapi";
const OPENAPI = `${API_DIR}/openapi.json`;
const CLIENT_DIR = "packages/api-client";
const GEN_PREFIX = `${CLIENT_DIR}/src/gen/`;
// Generated, documented "do not edit by hand" outputs. docs/api/contracts.md is
// hand-written policy, so it is not in this list and a conflict there stops.
const GENERATED_FILES = new Set([
  OPENAPI,
  "docs/api/routes.md",
  "docs/env-reference.md",
]);
const EXPORT_OPENAPI =
  "from src.main import app\nimport json\nwith open('openapi.json', 'w') as f:\n    json.dump(app.openapi(), f, indent=2)\n";
// Order matters: openapi.json feeds the client and the route index.
export const REGEN_STEPS = [
  {
    args: [
      "../../../scripts/agents/api-env.sh",
      "uv",
      "run",
      "--frozen",
      "--package",
      "fast-back",
      "python",
      "-c",
      EXPORT_OPENAPI,
    ],
    cmd: "bash",
    cwdSuffix: API_DIR,
    label: "openapi export",
  },
  { args: ["generate:api-client"], cmd: "pnpm", label: "generate:api-client" },
  { args: ["generate:api-routes"], cmd: "pnpm", label: "generate:api-routes" },
  {
    args: ["scripts/docs/env-reference.mjs"],
    cmd: "node",
    label: "env-reference",
  },
];

const REVISION = /^revision\s*(?::[^=]+)?=\s*["']([^"']+)["']/mu;
const DOWN =
  /^down_revision\s*(?::[^=]+)?=\s*(None|["'][^"']+["']|\([^)]*\))/mu;
const QUOTED = /["']([^"']+)["']/gu;

export function isGenerated(path) {
  return GENERATED_FILES.has(path) || path.startsWith(GEN_PREFIX);
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { out: (r.stdout ?? "").trim(), status: r.status ?? 1 };
}

export function defaultRunner(cmd, args, { cwd }) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  return r.status ?? 1;
}

// The step id and the parents of one migration file, or null for another file.
export function readStep(text) {
  const rev = REVISION.exec(text)?.[1];
  if (!rev) return null;
  const down = [...(DOWN.exec(text)?.[1] ?? "None").matchAll(QUOTED)].map(
    (m) => m[1]
  );
  return { down, rev };
}

// Alembic heads per versions directory from [{file, text}] (no database).
export function headsFromFiles(files) {
  const dirs = new Map();
  for (const { file, text } of files) {
    const dir = file.slice(0, file.lastIndexOf("/"));
    const step = readStep(text);
    if (!step) continue;
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push({ ...step, file });
  }
  const result = [];
  for (const [dir, entries] of dirs) {
    const parents = new Set(entries.flatMap((e) => e.down));
    const heads = entries.filter((e) => !parents.has(e.rev));
    if (heads.length > 1) result.push({ dir, heads });
  }
  return result;
}

// Alembic heads per versions directory, read from the working directory.
export function findHeads(cwd) {
  const files = git(cwd, ["ls-files", "--", "*/versions/*.py"])
    .out.split("\n")
    .filter(Boolean)
    .filter((file) => existsSync(join(cwd, file)))
    .map((file) => ({ file, text: readFileSync(join(cwd, file), "utf8") }));
  return headsFromFiles(files);
}

const VERSION_FILE = /.\/versions\/[^/]+\.py$/u;

// Alembic heads as they are in a git tree or commit (a merge-tree result), read
// with one `git cat-file --batch`; the working directory is never touched.
// Throws when git cannot read the tree.
export function findHeadsInTree(cwd, treeish) {
  const list = spawnSync("git", ["ls-tree", "-r", "--name-only", treeish], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (list.status !== 0) throw new Error(`git ls-tree ${treeish} failed`);
  const names = list.stdout.split("\n").filter((f) => VERSION_FILE.test(f));
  if (names.length === 0) return [];
  const batch = spawnSync("git", ["cat-file", "--batch"], {
    cwd,
    input: names.map((f) => `${treeish}:${f}\n`).join(""),
    maxBuffer: 256 * 1024 * 1024,
  });
  if (batch.status !== 0) throw new Error("git cat-file --batch failed");
  const out = batch.stdout;
  const files = [];
  let at = 0;
  for (const file of names) {
    const eol = out.indexOf(10, at);
    const [, type, size] = out.subarray(at, eol).toString("utf8").split(" ");
    if (type !== "blob") throw new Error(`${file} is not a file in ${treeish}`);
    const start = eol + 1;
    const end = start + Number(size);
    files.push({ file, text: out.subarray(start, end).toString("utf8") });
    at = end + 1;
  }
  return headsFromFiles(files);
}

function reportHeads(multi, branchAdded, attempted = null) {
  for (const { dir, heads } of multi) {
    const ids = heads.map((h) => h.rev).join(" and ");
    const mine = heads.find((h) => branchAdded.has(h.file)) ?? heads[0];
    console.error(
      `merge-dev: two Alembic heads in ${dir}: ${ids}. Re-parent ${mine.file} (set down_revision to the other head), then bump the head-pinning tests. ${attempted ? `Auto re-point failed (${attempted}) and was undone, the file is unchanged.` : "Not auto-edited."}`
    );
  }
}

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})_/u;
const DOWN_LINE = /^(down_revision\s*(?::[^=]+)?=\s*)["'][^"']+["']/mu;
const REVISES_LINE = /^(Revises:\s*).*$/mu;

function localToday(now) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

// Two heads in one versions directory, exactly one of them a file this branch
// added (and the only file it added there): point it at the other head and, when
// its filename date is before today, move it to today's date. Returns
// { error } when the shape is anything else, or { files, note } on success.
export function repointHead(root, multi, branchAdded, now = new Date()) {
  if (multi.length !== 1 || multi[0].heads.length !== 2) {
    return { error: "more than one directory or more than two heads" };
  }
  const { dir, heads } = multi[0];
  const mine = heads.filter((h) => branchAdded.has(h.file));
  const theirs = heads.filter((h) => !branchAdded.has(h.file));
  if (mine.length !== 1 || theirs.length !== 1) {
    return { error: "not exactly one head file added on this branch" };
  }
  const addedHere = [...branchAdded].filter(
    (f) => f.startsWith(`${dir}/`) && f.endsWith(".py")
  );
  if (addedHere.length !== 1) {
    return { error: `this branch added ${addedHere.length} files in ${dir}` };
  }
  const [head] = mine;
  const [parent] = theirs;
  if (head.down.length !== 1) {
    return { error: `${head.file} has no single down_revision` };
  }
  const path = join(root, head.file);
  const text = readFileSync(path, "utf8");
  if (!DOWN_LINE.test(text)) {
    return { error: `${head.file} has no plain down_revision line` };
  }
  // Replacer functions: a revision id containing $& or $' must stay literal.
  const next = text
    .replace(DOWN_LINE, (_m, lead) => `${lead}"${parent.rev}"`)
    .replace(REVISES_LINE, (_m, lead) => `${lead}${parent.rev}`);
  writeFileSync(path, next);
  let file = head.file;
  const undo = (error) => {
    if (file !== head.file) git(root, ["mv", file, head.file]);
    writeFileSync(join(root, head.file), text);
    git(root, ["add", "--", head.file]);
    return { attempted: true, error };
  };
  const today = localToday(now);
  const name = basename(file);
  const date = DATE_PREFIX.exec(name)?.[1];
  if (date && date < today) {
    const target = `${dir}/${today}_${name.slice(date.length + 1)}`;
    const mv = git(root, ["mv", head.file, target]);
    if (mv.status !== 0) return undo(`git mv failed: ${mv.out}`);
    file = target;
  }
  if (git(root, ["add", "--", file]).status !== 0) {
    return undo("git add failed");
  }
  if (findHeads(root).length > 0) {
    return undo("still two heads after re-pointing");
  }
  return {
    files: [file],
    note: `re-pointed ${head.file} onto ${parent.rev}${file === head.file ? "" : ` (now ${file})`}`,
  };
}

const MARKER = /^(<{7}|>{7})( |$)/mu;

// Refuse to commit staged content that still has conflict markers.
function stagedConflictProblem(root) {
  const check = git(root, ["diff", "--cached", "--check"]);
  if (check.status !== 0)
    return `staged content fails git diff --cached --check: ${check.out}`;
  const staged = git(root, [
    "diff",
    "--cached",
    "--name-only",
    "--diff-filter=AM",
  ])
    .out.split("\n")
    .filter(Boolean);
  for (const file of staged) {
    const path = join(root, file);
    if (existsSync(path) && MARKER.test(readFileSync(path, "utf8"))) {
      return `conflict markers remain in staged file ${file}`;
    }
  }
  return null;
}

function resolveGenerated(root, ref, unmerged, runner) {
  for (const file of unmerged) {
    const onDev = git(root, ["cat-file", "-e", `${ref}:${file}`]).status === 0;
    const r = onDev
      ? git(root, ["checkout", "--theirs", "--", file])
      : git(root, ["rm", "-q", "--", file]);
    if (r.status !== 0)
      return `merge-dev: could not take dev's side of ${file}`;
  }
  for (const step of REGEN_STEPS) {
    const stepCwd = step.cwdSuffix ? join(root, step.cwdSuffix) : root;
    if (runner(step.cmd, step.args, { cwd: stepCwd }) !== 0) {
      return `merge-dev: merge left in progress, "${step.label}" failed`;
    }
  }
  const paths = [...unmerged, ...GENERATED_FILES, GEN_PREFIX].filter((p) =>
    existsSync(join(root, p))
  );
  const add = git(root, ["add", "-A", "--", ...new Set(paths)]);
  if (add.status !== 0) return `merge-dev: git add failed: ${add.out}`;
  const bad = stagedConflictProblem(root);
  if (bad) return `merge-dev: merge left in progress, ${bad}`;
  const commit = git(root, ["commit", "--no-edit"]);
  if (commit.status !== 0) return `merge-dev: commit failed: ${commit.out}`;
  return null;
}

function finishCleanMerge(root, base, branchAdded, now) {
  const heads = findHeads(root);
  if (heads.length === 0) {
    return { code: 0, message: `merge-dev: merged ${base}, no conflicts` };
  }
  const fix = repointHead(root, heads, branchAdded, now);
  if (fix.error) {
    reportHeads(heads, branchAdded, fix.attempted ? fix.error : null);
    return {
      code: 1,
      message: `merge-dev: merged cleanly but Alembic has two heads (${fix.error})`,
    };
  }
  const c = git(root, [
    "commit",
    "-q",
    "-m",
    "chore(migrations): re-point head onto dev's Alembic head",
  ]);
  if (c.status !== 0)
    return { code: 1, message: `merge-dev: commit failed: ${c.out}` };
  return { code: 0, message: `merge-dev: merged ${base}, ${fix.note}` };
}

// The web apps read the client's git-ignored dist/, which a merge leaves as it
// was: tests and type checks then fail for reasons that are not in the branch.
// A checkout without the client's packages has nothing to build.
function rebuildClient(root, preHead, done, runner) {
  const same = git(root, [
    "diff",
    "--quiet",
    preHead,
    "HEAD",
    "--",
    CLIENT_DIR,
  ]);
  if (same.status === 0 || !existsSync(join(root, CLIENT_DIR, "node_modules")))
    return done;
  const args = ["--filter", "@barrelsgd/api-client", "run", "build"];
  if (runner("pnpm", args, { cwd: root }) !== 0) {
    return {
      code: 1,
      message: `${done.message}, but the API client build failed: run pnpm install, then pnpm ${args.join(" ")}`,
    };
  }
  return { ...done, message: `${done.message}, rebuilt the API client` };
}

export function mergeDev({
  base = "origin/dev",
  cwd = ROOT,
  fetch = true,
  runner = defaultRunner,
  now = new Date(),
} = {}) {
  const top = git(resolve(cwd), ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0)
    return { code: 1, message: "merge-dev: not inside a git repository" };
  const root = top.out;
  // A merge already in progress is resumed against its own MERGE_HEAD: no new
  // fetch (origin/dev may have moved) and no second merge.
  const mergeHead = git(root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
  const resuming = mergeHead.status === 0;
  const ref = resuming ? mergeHead.out : base;
  if (fetch && !resuming) {
    const [remote, ...branch] = base.split("/");
    const f = git(root, ["fetch", "-q", remote, branch.join("/")]);
    if (f.status !== 0)
      return { code: 1, message: "merge-dev: git fetch failed" };
  }
  const preHead = git(root, ["rev-parse", "HEAD"]).out;
  const merge = resuming
    ? { out: "", status: 1 }
    : git(root, ["merge", "--no-edit", base]);
  const unmerged = git(root, ["diff", "--name-only", "--diff-filter=U"])
    .out.split("\n")
    .filter(Boolean);
  const branchAdded = new Set(
    git(root, ["diff", "--name-only", "--diff-filter=A", `${ref}...${preHead}`])
      .out.split("\n")
      .filter(Boolean)
  );
  const multi = () => findHeads(root);

  if (merge.status === 0) {
    const done = finishCleanMerge(root, base, branchAdded, now);
    // Two Alembic heads do not undo the merge, so the client is still behind.
    return rebuildClient(root, preHead, done, runner);
  }
  if (unmerged.length === 0 && !resuming) {
    return {
      code: 1,
      message: `merge-dev: git merge failed without conflicts: ${merge.out}`,
    };
  }
  const hand = unmerged.filter((f) => !isGenerated(f));
  if (hand.length > 0) {
    return {
      code: 1,
      message: `merge-dev: merge left in progress, hand-written conflicts in: ${hand.join(", ")}. Resolve and \`git add\` them, then run merge-dev again instead of committing`,
    };
  }
  const heads = multi();
  let note = "";
  if (heads.length > 0) {
    const fix = repointHead(root, heads, branchAdded, now);
    if (fix.error) {
      reportHeads(heads, branchAdded, fix.attempted ? fix.error : null);
      return {
        code: 1,
        message: `merge-dev: merge left in progress, Alembic has two heads (${fix.error})`,
      };
    }
    note = `, ${fix.note}`;
  }
  const failure = resolveGenerated(root, ref, unmerged, runner);
  if (failure) return { code: 1, message: failure };
  const done = {
    code: 0,
    message: `merge-dev: merged ${base}, regenerated ${unmerged.length} generated file(s)${note}`,
  };
  return rebuildClient(root, preHead, done, runner);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const i = process.argv.indexOf("--base");
  const base = i > 0 ? process.argv[i + 1] : "origin/dev";
  const { code, message } = mergeDev({ base, cwd: process.cwd() });
  console[code === 0 ? "log" : "error"](message);
  process.exit(code);
}
