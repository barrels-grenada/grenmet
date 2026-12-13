#!/usr/bin/env node
// SessionStart: show the newest SESSION_LOG.md entries so a new session
// (Claude Code or Codex, any worktree) starts from the latest handoff.
//
// Newest first and size-capped. Claude Code saves SessionStart output over
// 10,000 characters to a file and shows only a 2,000-character preview of
// its *start*; Codex previews anything over ~2,500 tokens. The previous
// `tail -n 40` printed ~21 KB oldest-first, so agents saw the oldest
// entries and never the latest one.
//
// Order comes from each entry's own date and time, not its position: the
// log is meant to be newest at the top, but older parts were appended at the
// bottom, so file position alone shows the wrong end (audit, 12 Dec 2026).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEntries } from "../../scripts/agents/archive-session-log.mjs";
import { mainCheckoutRoot } from "./main-checkout.mjs";

const LOG_NAME = "SESSION_LOG.md";
// Below both clients' preview thresholds (10,000 chars; ~2,500 tokens).
export const MAX_OUTPUT_CHARS = 8000;

// Date, then an optional time ("T21:52:15Z", " ~20:45 UTC") at the start.
const ENTRY_STAMP =
  /^(?:- )?(\d{4}-\d{2}-\d{2})(?:[T ]~?(\d{1,2}):(\d{2})(?::(\d{2}))?)?/u;

/** Sortable "YYYY-MM-DDTHH:MM:SS" key; an entry without a time sorts at 00:00. */
export function entrySortKey(text) {
  const match = ENTRY_STAMP.exec(text);
  if (!match) return "";
  const [, date, hour = "0", minute = "00", second = "00"] = match;
  return `${date}T${hour.padStart(2, "0")}:${minute}:${second}`;
}

/** Newest entries first, whole entries only, within `budget` characters. */
export function renderHandoff(logText, logPath, budget = MAX_OUTPUT_CHARS) {
  // Newest by each entry's own stamp; equal stamps keep their file order.
  const entries = parseEntries(logText)
    .entries.map((entry) => entry.lines.join("\n").trim())
    .filter(Boolean)
    .map((text) => ({ key: entrySortKey(text), text }))
    .sort((a, b) => b.key.localeCompare(a.key))
    .map((entry) => entry.text);
  const header = `Latest ${LOG_NAME} entries, newest first. Older entries: ${logPath}\n`;
  const shown = [];
  let used = header.length;
  for (const entry of entries) {
    const cost = entry.length + 2;
    if (used + cost > budget) {
      if (shown.length === 0) {
        shown.push(`${entry.slice(0, budget - used - 3)}…`);
      }
      break;
    }
    shown.push(entry);
    used += cost;
  }
  return `${header}\n${shown.join("\n\n")}\n`;
}

/* c8 ignore start -- exercised via scripts/guardrails/agent-hook-behavior.test.mjs, not by running this file directly */
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const logPath = join(mainCheckoutRoot(), LOG_NAME);
  if (existsSync(logPath)) {
    process.stdout.write(renderHandoff(readFileSync(logPath, "utf8"), logPath));
  }
  process.exit(0);
}
/* c8 ignore stop */
