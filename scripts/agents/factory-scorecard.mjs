#!/usr/bin/env node
// Weekly factory scorecard: the "Measure" step of the factory-improve loop.
// A thin wrapper that prints `agents:flow`, `agents:delivery` and the CI and
// review section (flow-ci.mjs) as one markdown block for the weekly record in
// docs/agents/factory-scorecard.md.
//
// Usage: node scripts/agents/factory-scorecard.mjs [--since YYYY-MM-DD]
//          [--until YYYY-MM-DD] [--repo owner/name]
// Default window: the last full ISO week (Monday to Sunday, UTC). flow and
// delivery only take a trailing `--days` window, so they cover `since` up to
// now; the CI and review section covers exactly since..until.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildScorecard,
  cleanError,
  collect,
  parseArgs,
  renderMarkdown,
} from "./flow-ci.mjs";

const DAY_MS = 86_400_000;

/** Whole days from the window start to now, at least 1 (flow --days). */
export function daysSince(since, now = new Date()) {
  const start = Date.parse(`${since}T00:00:00.000Z`);
  if (Number.isNaN(start)) {
    return null;
  }
  return Math.max(1, Math.ceil((now.getTime() - start) / DAY_MS));
}

/** parts: [{title, text}]; a missing text is reported, never dropped. */
export function composeScorecard({ window, parts }) {
  const sections = parts.map(({ title, text }) => {
    const body = text?.trim() ? text.trim() : "unknown (command failed)";
    return `#### ${title}\n\n\`\`\`text\n${body}\n\`\`\``;
  });
  return [`### Factory scorecard ${window.since}..${window.until}`, ...sections]
    .join("\n\n")
    .concat("\n");
}

/** The per-change list is long; the weekly record keeps the summary. */
export function trimFlow(text) {
  if (typeof text !== "string") {
    return text;
  }
  const cut = text.indexOf("\nChanges (");
  return cut === -1 ? text : text.slice(0, cut);
}

function script(name, days) {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL(name, import.meta.url)), "--days", String(days)],
    { encoding: "utf8" }
  );
  return result.status === 0 ? result.stdout : null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const days = daysSince(opts.since);
  const window = { since: opts.since, until: opts.until };
  const card = buildScorecard({ window, data: await collect(opts) });
  const ci = renderMarkdown(card).split("\n").slice(2).join("\n");
  process.stdout.write(
    `${composeScorecard({
      window,
      parts: [
        { title: "Flow", text: trimFlow(script("flow.mjs", days)) },
        { title: "Delivery", text: script("delivery.mjs", days) },
      ],
    })}\n#### CI and review\n\n${ci}\n`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${cleanError(error)}\n`);
    process.exit(1);
  });
}
