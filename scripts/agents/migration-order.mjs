#!/usr/bin/env node
// Which migrations wait on branches, and whose parent has to change for a landing
// order? Every Alembic database is one chain, so two branches that both start from
// dev's last step give two heads as soon as the second one lands.
//
//   node scripts/agents/migration-order.mjs                 # what waits, per database
//   node scripts/agents/migration-order.mjs 4930 origin/x   # in this landing order
//   node scripts/agents/migration-order.mjs --fix           # repair the branch you are on
//
//   --base <ref>   what has landed (default origin/dev)
//   --onto <ref>   with --fix: the branch that lands just before yours (default: base)
//   --days <n>     without names: branches with a commit in the last n days (default 14)
//   --no-fetch     use the commits this clone already has
//
// Rows: OK      the first new step already follows the last landed one
//       CHANGE  the named line has to change once the rows above have landed
//       STOP    needs a person; the reason follows, and the next rows are worked out
//               as if this branch had not landed
// A branch without a new step for a database is left out there.
//
// Reading changes nothing. --fix needs the base joined into your branch first, edits
// only down_revision (and "Revises:") in steps the base does not have, and neither
// stages nor commits. It compares ids and parents, not what the steps do: run the
// migration tests afterwards. stack-check.mjs answers the other half, whether git
// merges the same order cleanly.
// Exit codes: 0 nothing to change, 1 at least one CHANGE or STOP, 2 usage or git error.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStep } from "./merge-dev.mjs";
import { resolve } from "./stack-check.mjs";

const EXIT_ERROR = 2;
const DAYS = 14;
const DAY_SECONDS = 86_400;
const SHORT_SHA = 9;
const MAX_NAMES = 3;
// Every Alembic chain lives in here; reading only this part keeps the list quick.
const API = "apps/api/fastapi";
const VERSION_FILE = /(?:^|\/)versions\/[^/]+\.py$/u;
const DOMAIN = /src\/(?<name>[^/]+)\/migrations\/versions$/u;
const TREE_LINE = /^\d+ blob (?<blob>[0-9a-f]+)\t(?<file>.+)$/u;
const NOT_WORK =
  /^origin(?:$|\/(?:HEAD|dev|staging|main)$|\/gh-readonly-queue\/)/u;
const DOWN_LINE = /^(?<lead>down_revision[^=\n]*=[ \t]*)["'][^"'\n]+["']/mu;
const REVISES_LINE = /^(?<lead>Revises:[ \t]*)[^\s"',]+/mu;

function git(cwd, args, input) {
  const r = spawnSync("git", args, {
    cwd,
    input,
    maxBuffer: 256 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: r.stdout, err: String(r.stderr ?? "") };
}

function must(cwd, args, input) {
  const r = git(cwd, args, input);
  if (!r.ok) throw new Error(`git ${args[0]} failed: ${r.err.trim()}`);
  return r.out;
}

const text = (buffer) => buffer.toString("utf8").trim();
const lines = (buffer) => text(buffer).split("\n").filter(Boolean);

/** "main" for the shared database, else the domain that owns it. */
export const databaseOf = (dir) => DOMAIN.exec(dir)?.groups.name ?? "main";

/** Reads migrations out of commits; a file that did not change is read once. */
function reader(cwd) {
  const known = new Map();
  const commits = new Map();
  const load = (blobs) => {
    const wanted = [...new Set(blobs)].filter((blob) => !known.has(blob));
    if (wanted.length === 0) return;
    const out = must(cwd, ["cat-file", "--batch"], `${wanted.join("\n")}\n`);
    let at = 0;
    for (const blob of wanted) {
      const eol = out.indexOf(10, at);
      const size = Number(out.toString("utf8", at, eol).split(" ")[2]);
      const source = out.toString("utf8", eol + 1, eol + 1 + size);
      known.set(blob, { ...readStep(source), text: source });
      at = eol + size + 2;
    }
  };
  return (sha) => {
    if (!commits.has(sha)) {
      const files = lines(
        must(cwd, ["ls-tree", "-r", "--full-tree", sha, "--", API])
      )
        .map((line) => TREE_LINE.exec(line)?.groups)
        .filter((entry) => entry && VERSION_FILE.test(entry.file));
      load(files.map(({ blob }) => blob));
      commits.set(
        sha,
        chains(files.map(({ blob, file }) => ({ ...known.get(blob), file })))
      );
    }
    return commits.get(sha);
  };
}

// Files whose id another file of the same branch already has, per Map of steps.
const twins = new WeakMap();
const twinsOf = (steps) => twins.get(steps) ?? [];

/** Map of versions directory to a Map of step id to step. */
function chains(files) {
  const found = new Map();
  for (const step of files) {
    if (!step.rev) continue;
    const dir = dirname(step.file);
    if (!found.has(dir)) found.set(dir, new Map());
    const steps = found.get(dir);
    if (steps.has(step.rev)) twins.set(steps, [...twinsOf(steps), step]);
    else steps.set(step.rev, step);
  }
  return found;
}

export function headsOf(steps) {
  const parents = new Set([...steps.values()].flatMap((step) => step.down));
  return [...steps.keys()].filter((rev) => !parents.has(rev));
}

/** Steps from the first to `head`, every parent before its child. */
function inOrder(steps, head) {
  const seen = new Set();
  const order = [];
  const stack = [{ done: false, rev: head }];
  while (stack.length > 0) {
    const { done, rev } = stack.pop();
    if (done) order.push(rev);
    if (done || seen.has(rev) || !steps.has(rev)) continue;
    seen.add(rev);
    stack.push({ done: true, rev });
    for (const parent of steps.get(rev).down)
      stack.push({ done: false, rev: parent });
  }
  return order;
}

const withoutParent = (step) =>
  step.text.replace(DOWN_LINE, "").replace(REVISES_LINE, "");

/**
 * What one branch has to do in one database: its new steps in order, and the
 * parents that differ from "the new step before it, or the last landed step".
 */
export function planSteps(landed, mine) {
  const fresh = new Set([...mine.keys()].filter((rev) => !landed.has(rev)));
  const plan = { changes: [], notes: [], problems: [], steps: [] };
  for (const { file, rev } of twinsOf(mine))
    plan.problems.push(
      `${file} and ${mine.get(rev).file} are both step ${rev}`
    );
  if (fresh.size === 0) return plan;
  const landedHeads = headsOf(landed);
  if (landedHeads.length > 1) {
    plan.problems.push(`what landed has two heads: ${landedHeads.join(", ")}`);
    return plan;
  }
  const heads = headsOf(mine);
  const freshHeads = heads.filter((rev) => fresh.has(rev));
  const ends = freshHeads.length > 0 ? freshHeads : heads;
  if (ends.length !== 1) {
    plan.problems.push(
      `the branch itself has ${ends.length} heads: ${ends.join(", ")}`
    );
    return plan;
  }
  plan.steps = inOrder(mine, ends[0])
    .filter((rev) => fresh.has(rev))
    .map((rev) => mine.get(rev));
  if (plan.steps.length !== fresh.size)
    plan.problems.push("some new steps are not connected to the last one");
  const names = new Map([...landed.values()].map((s) => [s.file, s.rev]));
  let parent = landedHeads[0];
  for (const step of plan.steps) {
    if (names.has(step.file))
      plan.problems.push(
        `${step.file} is ${step.rev} here and ${names.get(step.file)} in what landed`
      );
    if (step.down.length > 1 || (parent && step.down.length === 0))
      plan.problems.push(
        `${step.file} has ${step.down.length} parents; set it by hand`
      );
    else if (parent && step.down[0] !== parent && !DOWN_LINE.test(step.text))
      plan.problems.push(
        `${step.file} has no plain down_revision line; its parent has to be ${parent}`
      );
    else if (parent && step.down[0] !== parent)
      plan.changes.push({
        file: step.file,
        from: step.down[0],
        rev: step.rev,
        to: parent,
      });
    parent = step.rev;
  }
  return plan;
}

/**
 * Landed steps the branch has with another text, or no longer has. It may just be
 * behind; it must not have changed or removed them, and two steps must not share one
 * id. `fixed` is the base: what it holds never changes, a branch before this one can.
 */
function compareShared({ bases, fixed, landed, mine }) {
  const problems = [];
  const notes = [];
  for (const [rev, { file, from }] of landed)
    if (!mine.has(rev) && bases(from).some((steps) => steps.has(rev)))
      problems.push(
        `this branch removes ${file}, which ${from.label} has; put it back`
      );
  for (const [rev, step] of mine) {
    const there = landed.get(rev);
    if (!there || (there.text === step.text && there.file === step.file))
      continue;
    const before = bases(there.from).map((steps) => steps.get(rev));
    const same = (a, b) => a?.text === b.text && a.file === b.file;
    if (before.some((old) => same(old, step))) continue;
    const { label } = there.from;
    const known = before.some(Boolean);
    if (known && there.from === fixed)
      problems.push(
        `${step.file} is already in ${label}, and this branch changes it; add a new step instead`
      );
    else if (withoutParent(step) === withoutParent(there))
      notes.push(
        `${step.file} is also in ${label} with another parent or name; join ${label} and keep its copy`
      );
    else if (known)
      problems.push(
        `${step.file} says something else in ${label}; settle which text is right before either lands`
      );
    else
      problems.push(
        `${step.file} and ${basename(there.file)} (${label}) are different steps with the same id ${rev}; give yours a new id and file name`
      );
  }
  return { notes, problems };
}

/** Test files that name both the step and the parent it loses. */
function pinnedIn(cwd, sha, { from, rev }) {
  const found = git(cwd, [
    "grep",
    "-lF",
    "--all-match",
    ...["-e", rev, "-e", from, sha, "--", "*test_*.py"],
  ]);
  return found.ok
    ? lines(found.out).map((line) => line.slice(sha.length + 1))
    : [];
}

/** The rows per database for branches landing in the given order. */
export function plan({
  base = "origin/dev",
  cwd = process.cwd(),
  fetch = true,
  names,
}) {
  const read = reader(cwd);
  const start = resolve(cwd, base, fetch);
  const landed = new Map();
  const land = (dir, steps, from) => {
    if (!landed.has(dir)) landed.set(dir, new Map());
    for (const step of steps) landed.get(dir).set(step.rev, { ...step, from });
  };
  for (const [dir, steps] of read(start.sha)) land(dir, steps.values(), start);
  const databases = new Map();
  for (const name of names) {
    const item = resolve(cwd, name, fetch);
    const basesOf = new Map();
    const bases = (from) => {
      if (!basesOf.has(from.sha))
        basesOf.set(
          from.sha,
          lines(must(cwd, ["merge-base", "--all", from.sha, item.sha]))
        );
      return basesOf.get(from.sha).map((sha) => read(sha));
    };
    const chain = read(item.sha);
    for (const dir of new Set([...landed.keys(), ...chain.keys()])) {
      const mine = chain.get(dir) ?? new Map();
      if (!landed.has(dir)) landed.set(dir, new Map());
      const there = landed.get(dir);
      if (!databases.has(dir))
        databases.set(dir, { dir, rows: [], start: headsOf(there) });
      const row = planSteps(there, mine);
      const shared = compareShared({
        bases: (from) => bases(from).map((dirs) => dirs.get(dir) ?? new Map()),
        fixed: start,
        landed: there,
        mine,
      });
      row.notes.push(...shared.notes);
      row.problems.push(...shared.problems);
      for (const change of row.changes)
        change.pinned = pinnedIn(cwd, item.sha, change);
      databases.get(dir).rows.push({ ...item, ...row, state: stateOf(row) });
      if (row.problems.length > 0) continue;
      const changed = new Map(row.changes.map((c) => [c.rev, c]));
      land(
        dir,
        row.steps.map((step) =>
          changed.has(step.rev) ? reparented(step, changed.get(step.rev)) : step
        ),
        item
      );
    }
  }
  return [...databases.values()];
}

function stateOf({ changes, notes, problems, steps }) {
  if (problems.length > 0) return "STOP";
  if (changes.length + notes.length > 0) return "CHANGE";
  return steps.length > 0 ? "OK" : "NONE";
}

function recentRefs(cwd, { base, days, now }) {
  const since = now / 1000 - days * DAY_SECONDS;
  return lines(
    must(cwd, [
      "for-each-ref",
      "--sort=committerdate",
      "--format=%(committerdate:unix) %(objectname) %(refname:short)",
      "--no-merged",
      base,
      "refs/remotes/origin",
    ])
  )
    .map((line) => line.split(" "))
    .filter(([date, , ref]) => Number(date) >= since && !NOT_WORK.test(ref))
    .map(([, sha, ref]) => ({ ref, sha }));
}

/** Steps on recent branches that the base does not have, each named once. */
export function waiting({
  base = "origin/dev",
  cwd = process.cwd(),
  days = DAYS,
  fetch = true,
  now = Date.now(),
}) {
  const read = reader(cwd);
  const { sha: start } = resolve(cwd, base, fetch);
  const there = read(start);
  const databases = new Map();
  for (const { ref, sha } of recentRefs(cwd, { base: start, days, now }))
    for (const [dir, steps] of read(sha)) {
      const landed = there.get(dir) ?? new Map();
      const fresh = headsOf(steps)
        .flatMap((head) => inOrder(steps, head))
        .filter((rev) => !landed.has(rev))
        .map((rev) => steps.get(rev))
        .concat(twinsOf(steps));
      if (fresh.length === 0) continue;
      if (!databases.has(dir))
        databases.set(dir, { dir, start: headsOf(landed), steps: new Map() });
      const known = databases.get(dir).steps;
      for (const { down, file, rev } of fresh) {
        const key = `${file} ${rev} ${down.join(",")}`;
        if (!known.has(key))
          known.set(key, { branches: new Set(), down, file, rev });
        known.get(key).branches.add(ref);
      }
    }
  return [...databases.values()].map((database) => ({
    ...database,
    steps: [...database.steps.values()].map((step) => ({
      ...step,
      branches: [...step.branches],
    })),
  }));
}

function stepsHere(cwd) {
  const files = lines(
    must(cwd, [
      "ls-files",
      "-co",
      "--exclude-standard",
      "--deduplicate",
      "--",
      API,
    ])
  ).filter((file) => VERSION_FILE.test(file) && existsSync(join(cwd, file)));
  return chains(
    files.map((file) => {
      const source = readFileSync(join(cwd, file), "utf8");
      return { ...readStep(source), file, text: source };
    })
  );
}

/** The file with another parent, or an error when the line is not a plain one. */
export function withParent(source, { file, rev, to }) {
  const next = source
    .replace(DOWN_LINE, (_m, lead) => `${lead}"${to}"`)
    .replace(REVISES_LINE, (_m, lead) => `${lead}${to}`);
  const step = readStep(next);
  if (step?.rev !== rev || step.down.length !== 1 || step.down[0] !== to)
    throw new Error(
      `${file} has no plain down_revision line; change it by hand`
    );
  return next;
}

const reparented = (step, change) => ({
  ...step,
  down: [change.to],
  text: withParent(step.text, change),
});

/**
 * The new parent has to exist here, or Alembic cannot load the chain. Asking for the
 * same text also keeps a landed step from being repaired by mistake.
 */
function requireJoined(here, landed, label) {
  for (const [dir, steps] of landed)
    for (const [rev, step] of steps) {
      const mine = here.get(dir)?.get(rev);
      if (!mine)
        throw new Error(
          `${rev} from ${label} is not here; join ${label} first`
        );
      if (mine.text !== step.text || mine.file !== step.file)
        throw new Error(
          `${mine.file} differs from ${label}; a step that landed is never changed`
        );
    }
}

/** Repairs the checked-out branch. Everything is worked out before a file is written. */
export function fix({
  base = "origin/dev",
  cwd = process.cwd(),
  fetch = true,
  onto = base,
}) {
  const root = text(must(cwd, ["rev-parse", "--show-toplevel"]));
  const read = reader(root);
  const landed = read(resolve(root, base, fetch).sha);
  const before = read(resolve(root, onto, fetch).sha);
  const here = stepsHere(root);
  requireJoined(here, landed, base);
  requireJoined(here, before, onto);
  for (const [dir, steps] of landed)
    for (const rev of steps.keys())
      if (!before.get(dir)?.has(rev))
        throw new Error(
          `${onto} does not have ${rev} yet; it has to join ${base}`
        );
  const edits = [];
  for (const [dir, mine] of here) {
    const { changes, problems } = planSteps(before.get(dir) ?? new Map(), mine);
    if (problems.length > 0)
      throw new Error(`${databaseOf(dir)} database: ${problems.join("; ")}`);
    for (const change of changes)
      edits.push({
        ...change,
        next: withParent(mine.get(change.rev).text, change),
        pinned: pinnedHere(root, change),
      });
  }
  for (const { file, next } of edits) writeFileSync(join(root, file), next);
  return edits;
}

function pinnedHere(cwd, { from, rev }) {
  const args = [
    "grep",
    "-lF",
    "--untracked",
    "--all-match",
    "-e",
    rev,
    "-e",
    from,
  ];
  const found = git(cwd, [...args, "--", "*test_*.py"]);
  return found.ok ? lines(found.out) : [];
}

function formatChange({ file, from, pinned, to }) {
  const tests =
    pinned?.length > 0 ? `\n          also named in ${pinned.join(", ")}` : "";
  return `          ${file}\n          down_revision "${from}" becomes "${to}"${tests}`;
}

const titleOf = ({ dir, start }) =>
  `${databaseOf(dir)} database, last landed step: ${start.join(" and ") || "none"}`;

export function formatPlan(database) {
  const rows = database.rows.flatMap((row, i) => {
    if (row.state === "NONE") return [];
    const ids = row.steps.map(({ rev }) => rev);
    const span = ids.length > 1 ? `${ids[0]} to ${ids.at(-1)}` : ids[0];
    const size = ids.length > 0 ? `: ${ids.length} new (${span})` : "";
    return [
      `  ${String(i + 1).padStart(2)} ${row.state.padEnd(6)} ${row.label} (${row.sha.slice(0, SHORT_SHA)})${size}`,
      ...[...row.problems, ...row.notes].map((line) => `          ${line}`),
      ...(row.problems.length > 0 ? [] : row.changes.map(formatChange)),
    ].join("\n");
  });
  return [titleOf(database), ...rows].join("\n");
}

export function formatWaiting(database) {
  const out = [titleOf(database)];
  let group = "";
  for (const { branches, down, file, rev } of database.steps) {
    const more = branches.length - MAX_NAMES;
    const names = `${branches.slice(-MAX_NAMES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
    if (names !== group) out.push(`  on ${names}`);
    group = names;
    out.push(
      `    ${rev} after ${down.join(" and ") || "nothing"}  (${basename(file)})`
    );
  }
  return out.join("\n");
}

export function parseArgs(argv) {
  const options = { base: "origin/dev", days: DAYS, fetch: true, fix: false };
  const names = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--no-fetch") options.fetch = false;
    else if (flag === "--fix") options.fix = true;
    else if (["--base", "--days", "--onto"].includes(flag) && argv[i + 1])
      options[flag.slice(2)] = argv[++i];
    else if (flag.startsWith("-")) throw new Error(`Unknown argument: ${flag}`);
    else names.push(flag);
  }
  options.days = Number(options.days);
  if (!(options.days > 0)) throw new Error("--days needs a number above 0");
  if (options.fix && names.length > 0)
    throw new Error("--fix repairs the branch you are on; it takes no names");
  if (options.onto && !options.fix) throw new Error("--onto belongs to --fix");
  return { ...options, names };
}

function main(argv) {
  const cwd = process.cwd();
  const options = { ...parseArgs(argv), cwd };
  if (options.fetch) must(cwd, ["fetch", "-q", "origin"]);
  if (options.fix) {
    const edits = fix(options);
    for (const edit of edits) console.log(formatChange(edit).trimStart());
    console.log(
      edits.length > 0
        ? "Changed, not staged. Run the migration tests, then commit."
        : "Nothing to change."
    );
    return 0;
  }
  if (options.names.length === 0) {
    const found = waiting(options);
    console.log(
      found.map(formatWaiting).join("\n\n") || "No branch has a waiting step."
    );
    return 0;
  }
  const databases = plan(options);
  const shown = databases.filter(({ rows }) =>
    rows.some(({ state }) => state !== "NONE")
  );
  console.log(shown.map(formatPlan).join("\n\n") || "No new steps.");
  return shown.some(({ rows }) =>
    rows.some(({ state }) => state === "CHANGE" || state === "STOP")
  )
    ? 1
    : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = EXIT_ERROR;
  }
}
