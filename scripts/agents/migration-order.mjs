#!/usr/bin/env node
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { readStep } from "./merge-dev.mjs";
import { parseArgs, readGit, resolveOrder } from "./stack-check.mjs";

const VERSIONS =
  /^apps\/api\/fastapi\/(?:alembic|src\/[^/]+\/migrations)\/versions\/[^/]+\.py$/u;

function readChains(cwd, sha) {
  const files = readGit(cwd, ["ls-tree", "-r", "--name-only", sha])
    .split("\n")
    .filter((file) => VERSIONS.test(file));
  const chains = new Map();
  if (files.length === 0) return chains;
  const source = readGit(cwd, ["cat-file", "--batch"], {
    encoding: "buffer",
    input: Buffer.from(files.map((file) => `${sha}:${file}\n`).join("")),
  });
  let offset = 0;
  for (const file of files) {
    const eol = source.indexOf(10, offset);
    const [, type, size] = source.toString("utf8", offset, eol).split(" ");
    if (type !== "blob") throw new Error(`Could not read ${file} at ${sha}`);
    const end = eol + 1 + Number(size);
    const text = source.toString("utf8", eol + 1, end);
    offset = end + 1;
    const step = readStep(text);
    if (!step) continue;
    const dir = dirname(file);
    if (!chains.has(dir)) chains.set(dir, new Map());
    const chain = chains.get(dir);
    if (chain.has(step.rev))
      throw new Error(`${dir}: duplicate revision ${step.rev} at ${sha}`);
    chain.set(step.rev, { ...step, file, text });
  }
  return chains;
}

function heads(steps) {
  const parents = new Set([...steps.values()].flatMap(({ down }) => down));
  return [...steps.keys()].filter((rev) => !parents.has(rev));
}

function linkNewSteps(landed, mine, fresh) {
  const newIds = new Set(fresh.map(({ rev }) => rev));
  const files = new Set([...landed.values()].map(({ file }) => file));
  const nextByParent = new Map();
  let first;
  for (const step of fresh) {
    const [parent] = step.down;
    if (files.has(step.file))
      return { problem: `${step.file} already names a different revision` };
    if (step.down.length > 1 || (parent && !mine.has(parent)))
      return { problem: `${step.file} needs a manual parent review` };
    if (newIds.has(parent)) {
      if (nextByParent.has(parent))
        return { problem: `new migrations branch at ${parent}` };
      nextByParent.set(parent, step);
    } else {
      if (first)
        return { problem: "new migrations have multiple starting points" };
      first = step;
    }
  }
  if (!first) return { problem: "new migrations have no starting point" };
  return { first, nextByParent };
}

function addSteps(landed, mine) {
  const fresh = [...mine.values()].filter(({ rev }) => !landed.has(rev));
  if (fresh.length === 0) return { landed, changes: [] };

  const formerHeads = heads(landed);
  if (landed.size > 0 && formerHeads.length !== 1)
    return {
      problem: `the previous migrations have ${formerHeads.length} heads`,
    };
  const links = linkNewSteps(landed, mine, fresh);
  if (links.problem) return links;
  const { first, nextByParent } = links;

  const combined = new Map(landed);
  let parent = formerHeads[0];
  for (let step = first; step; step = nextByParent.get(step.rev)) {
    combined.set(step.rev, { ...step, down: parent ? [parent] : [] });
    parent = step.rev;
  }
  if (combined.size !== landed.size + fresh.length)
    return { problem: "some new migrations are disconnected" };
  const from = first.down[0];
  const to = formerHeads[0];
  const changes = from === to ? [] : [{ file: first.file, from, to }];
  return { landed: combined, changes };
}

export function plan({
  cwd = process.cwd(),
  base = "origin/dev",
  fetch = true,
  names,
}) {
  const { start, items } = resolveOrder({ base, cwd, fetch, names });
  const landed = readChains(cwd, start);
  return items.map((item) => {
    const changes = [];
    const problems = [];
    const next = new Map();
    for (const [dir, mine] of readChains(cwd, item.sha)) {
      const previous = landed.get(dir) ?? new Map();
      const reused = [...mine.values()].find(({ rev, file, text }) => {
        const known = previous.get(rev);
        return known && (known.file !== file || known.text !== text);
      });
      if (reused) {
        problems.push(
          `${reused.file}: existing revision ${reused.rev} differs, review it before ordering the migrations`
        );
        continue;
      }
      const row = addSteps(previous, mine);
      if (row.problem) problems.push(`${dir}: ${row.problem}`);
      else {
        next.set(dir, row.landed);
        changes.push(...row.changes);
      }
    }
    // Carry forward proposed changes only for a branch whose migration plan is complete.
    if (problems.length === 0)
      for (const [dir, chain] of next) landed.set(dir, chain);
    return { ...item, changes, problems };
  });
}

export function formatPlan({ label, sha, changes, problems }) {
  let state = changes.length > 0 ? "CHANGE" : "OK";
  if (problems.length > 0) state = "REVIEW";
  const lines = changes.map(
    ({ file, from, to }) =>
      `  ${file}: down_revision ${from ?? "None"} becomes ${to ?? "None"}`
  );
  return [
    `${state} ${label} (${sha.slice(0, 9)})`,
    ...lines,
    ...problems.map((problem) => `  ${problem}`),
  ].join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const rows = plan(parseArgs(process.argv.slice(2), "migration-order.mjs"));
    for (const row of rows) console.log(formatPlan(row));
    process.exitCode = rows.some(
      ({ changes, problems }) => changes.length || problems.length
    )
      ? 1
      : 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
