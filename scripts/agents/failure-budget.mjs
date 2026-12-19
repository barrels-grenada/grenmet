#!/usr/bin/env node
// Failure budget (AGENTS.md "Always"): when the same check fails twice with the
// same error, the agent stops editing, reports the raw output and its proposed
// fix, and waits. Without this check the rule was prose only, and agents kept
// looping on a failing test.
//
// Runs after a shell command in Claude Code (PostToolUseFailure and PostToolUse)
// and Codex (PostToolUse). It reads only the hook input and its own state file
// (~/.cache/grenmet-failure-budget, private to the user),
// never runs a check itself, and never fails the tool flow: any error exits 0.
// When the budget is spent it exits 2 with the reason on stderr, which both
// clients show to the agent. The owner registers it in .claude/settings.json
// and .codex/config.toml (enforcement files).

import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const BUDGET = 2;

const CHECK_COMMAND =
  /\b(?:pytest|vitest|playwright|tsc|mypy|pyright|ruff|biome|ultracite|node\s+--test|lint\.sh|turbo\s+run\s+(?:test|type-check|lint)|pnpm\s+(?:-s\s+)?(?:test|type-check|lint|verify|check|guardrails)\S*)\b/u;

export const isCheckCommand = (command) =>
  typeof command === "string" && CHECK_COMMAND.test(command);

const COMMAND_SEPARATOR = /&&|;/u;
const CD_STEP = /^cd\s/u;
const ENV_PREFIX = /^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/u;
const HEAVY_PREFIX = /^heavy\s+/u;
const WHITESPACE = /\s+/gu;

/** One key per check, whatever folder, environment or wrapper it ran under. */
export function commandKey(command) {
  return command
    .split(COMMAND_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => !CD_STEP.test(part))
    .join(" && ")
    .replace(ENV_PREFIX, "")
    .replace(HEAVY_PREFIX, "")
    .replace(WHITESPACE, " ")
    .trim();
}

const FAILURE_LINE =
  /(?:FAILED|ERROR|Error|error TS\d+|✖|AssertionError|not ok|failed|Traceback)/u;
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const DURATION = /\b\d+(?:\.\d+)?\s?(?:ms|s|m)\b/gu;
const TIMESTAMP = /\b\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?\b/gu;
const ADDRESS = /0x[0-9a-f]+/giu;
const TEMP_PATH = /\/tmp\/\S+/gu;

const normalise = (line) =>
  line
    .replace(ANSI_COLOUR, "")
    .replace(DURATION, "<time>")
    .replace(TIMESTAMP, "<timestamp>")
    .replace(ADDRESS, "<addr>")
    .replace(TEMP_PATH, "<tmp>")
    .trim();

/** A short fingerprint of the error lines, stable across timings and temp paths. */
export function failureSignature(text) {
  const lines = String(text).split("\n").map(normalise).filter(Boolean);
  const errors = lines.filter((line) => FAILURE_LINE.test(line));
  const chosen = errors.length > 0 ? errors : lines.slice(-20);
  return createHash("sha256")
    .update(chosen.join("\n"))
    .digest("hex")
    .slice(0, 16);
}

/** The failure output, or null when the command passed. */
export function failureText(input) {
  if (typeof input?.error === "string") return input.error;
  const response = input?.tool_response;
  const code = response?.exit_code ?? response?.exitCode;
  if (typeof code === "number" && code !== 0) {
    return [response.stdout, response.stderr].filter(Boolean).join("\n");
  }
  return null;
}

export const budgetMessage = (command) =>
  `Failure budget (AGENTS.md): \`${command}\` failed twice with the same error. ` +
  "Stop editing. Report the raw error output and your proposed fix to the owner, then wait " +
  "(routines: mark the run record blocked). Do not run it again until the owner answers.";

const UNSAFE_NAME = /[^\w-]/gu;

const stateFile = (dir, sessionId) =>
  join(dir, `${String(sessionId || "unknown").replace(UNSAFE_NAME, "_")}.json`);

function readState(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export const DEFAULT_STATE_DIR = join(
  homedir(),
  ".cache",
  "grenmet-failure-budget"
);

/**
 * A private state folder: created 0700, must be a real directory owned by
 * this user (not a symlink), so another local user cannot plant or read state.
 */
export function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!stat.isDirectory() || (uid !== null && stat.uid !== uid)) {
    throw new Error(`${dir} is not a private directory of this user`);
  }
  if (stat.mode % 0o100 !== 0) chmodSync(dir, 0o700);
  return dir;
}

/** Writes the state through a new temp file and a rename (no symlink follow). */
function writeState(path, state) {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
  renameSync(temp, path);
}

/** Records one result; returns the message to show the agent, or null. */
export function handle(input, dir = DEFAULT_STATE_DIR) {
  const command = input?.tool_input?.command;
  if (!isCheckCommand(command)) return null;
  const key = commandKey(command);
  const path = stateFile(privateDir(dir), input.session_id);
  const state = readState(path);
  const text = failureText(input);
  let message = null;
  if (text === null) {
    delete state[key];
  } else {
    const signature = failureSignature(text);
    const previous = state[key];
    const count = previous?.signature === signature ? previous.count + 1 : 1;
    state[key] = { signature, count };
    if (count >= BUDGET) message = budgetMessage(key);
  }
  writeState(path, state);
  return message;
}

/* c8 ignore start -- the stdin wrapper; handle() is tested directly */
if (import.meta.url === `file://${process.argv[1]}`) {
  let data = "";
  process.stdin.on("data", (chunk) => {
    data += chunk;
  });
  process.stdin.on("end", () => {
    try {
      const message = handle(JSON.parse(data || "{}"));
      if (message) {
        process.stderr.write(`${message}\n`);
        process.exit(2);
      }
    } catch {
      // Never block the tool flow on a fault in this check.
    }
    process.exit(0);
  });
}
/* c8 ignore stop */
