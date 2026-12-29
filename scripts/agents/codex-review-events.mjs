// What a Codex review did, read from the events of `codex exec --json`.
// The files are untrusted PR content, and a review may be given a real checkout:
// links are never followed, one file that cannot be read is passed over, and the
// size of what is compared and the time it may take are limited.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_CHARACTERS = 1024 * 1024;
const MAX_COMMAND_CHARACTERS = 64 * 1024;
const COMPARE_BUDGET_MS = 20_000;

function* parsedEvents(events) {
  for (const line of String(events ?? "").split("\n")) {
    try {
      yield JSON.parse(line) ?? {};
    } catch {
      // Not an event.
    }
  }
}

/**
 * The errors of a run, one per line as Codex prints them without `--json`. With
 * it they are events, for example when the usage limit is reached.
 */
export function errorMessages(events) {
  const messages = [];
  for (const { error, message, type } of parsedEvents(events)) {
    const text = type === "turn.failed" ? error?.message : message;
    if ((type === "error" || type === "turn.failed") && text)
      messages.push(`ERROR: ${String(text).replaceAll("\n", " ")}`);
  }
  return messages;
}

function* completedCommands(events) {
  for (const { item, type } of parsedEvents(events)) {
    if (type === "item.completed" && item?.type === "command_execution") {
      yield item;
    }
  }
}

/** How many commands of the review worked and failed, from `codex exec --json`. */
export function countCommands(events) {
  const count = { failed: 0, worked: 0 };
  for (const item of completedCommands(events)) {
    count[item.exit_code === 0 ? "worked" : "failed"]++;
  }
  return count;
}

const QUOTING = /["'\\]/gu;
const HERE = /(?<![\w.])\.\//gu;
const PATH_CHARACTER = /[\w./-]/u;
// What stands before the name of a program: nothing, `sh -c`, or an operator.
const PROGRAM_NEXT = /(?:^|[|;&(\n]|\s-l?c)\s*$/u;
// `rg -n` and `grep -n` begin a line with the path and the line number.
const SEARCH_HIT = /^(?:\.\/)?([^:\n]+):\d+:/gmu;
const READS_DIFF = /pr-\d+\.diff|\.\.\/work\b/u;
// What rg, grep, cat -n and nl put before a line of the file.
const LINE_PREFIX = /^(?:[^:\n]+:)?\s*\d+[:\t -]\s*/u;
const MIN_LINE_LENGTH = 8;
// Stands for bytes that are no text. Two such names can look the same, and one
// of them can be a link, so neither is opened.
const UNREADABLE_NAME = "\uFFFD";

/** The regular files below `dir`, relative to it. Links are not followed. */
function listFiles(dir, late) {
  const files = [];
  const folders = [""];
  while (folders.length > 0 && !late()) {
    const folder = folders.pop();
    let entries;
    try {
      entries = readdirSync(join(dir, folder), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (path === ".git" || path.includes(UNREADABLE_NAME)) continue;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  return files;
}

/**
 * Whether the text holds this path itself, not a longer one around it, and not
 * as the program that is run: a file may be called `rg`.
 */
function namesPath(text, path) {
  for (
    let at = text.indexOf(path);
    at !== -1;
    at = text.indexOf(path, at + 1)
  ) {
    const around = `${text[at - 1] ?? " "}${text[at + path.length] ?? " "}`;
    const before = text.slice(Math.max(0, at - 16), at);
    if (!(PATH_CHARACTER.test(around) || PROGRAM_NEXT.test(before))) {
      return true;
    }
  }
  return false;
}

/** The lines of an output, with and without what a search puts before them. */
function outputLines(output) {
  const lines = new Set();
  for (const text of output.split("\n")) {
    lines.add(text.trim());
    lines.add(text.replace(LINE_PREFIX, "").trim());
  }
  return lines;
}

/**
 * Whether a line of the file is in the output. A line that is the name of a file
 * proves nothing, because a listing shows it too.
 */
function showsContent({ lines, output }, dir, path, names) {
  let content;
  try {
    const file = join(dir, path);
    if (statSync(file).size > MAX_FILE_BYTES) return false;
    content = readFileSync(file, "utf8").trim();
  } catch {
    return false;
  }
  if (content === "" || names.has(content) || path.includes(content)) {
    return false;
  }
  if (content.length < MIN_LINE_LENGTH) return lines.has(content);
  return (
    content.split("\n").some((text) => {
      const line = text.trim();
      return (
        line.length >= MIN_LINE_LENGTH &&
        lines.has(line) &&
        !names.has(line) &&
        !path.includes(line)
      );
    }) ||
    (content.includes("\n") && output.includes(content))
  );
}

/**
 * The files of the copy that a working command named and whose text is in its
 * output. It shows that codex read from them, not that it read them to the end.
 * With `work`, the folder that holds the diff as a file, a command that names it
 * does not count: the text of a changed file is in the diff too.
 */
export function openedFiles(
  events,
  { budgetMs = COMPARE_BUDGET_MS, dir, work }
) {
  const end = performance.now() + budgetMs;
  const late = () => performance.now() >= end;
  const files = listFiles(dir, late);
  const names = new Set(files);
  const opened = new Set();
  for (const item of completedCommands(events)) {
    const full = String(item.command).slice(0, MAX_COMMAND_CHARACTERS);
    if (
      item.exit_code !== 0 ||
      !item.aggregated_output ||
      (work && (READS_DIFF.test(full) || full.includes(work)))
    ) {
      continue;
    }
    const output = String(item.aggregated_output).slice(
      0,
      MAX_OUTPUT_CHARACTERS
    );
    const command = full
      .replaceAll(QUOTING, "")
      .replaceAll(`${dir}/`, "")
      .replaceAll(HERE, "");
    const hits = new Set(
      [...output.matchAll(SEARCH_HIT)].map(([, path]) =>
        path.replace(`${dir}/`, "")
      )
    );
    const shown = { lines: outputLines(output), output };
    for (const file of files) {
      if (late()) return [...opened].sort();
      if (
        !opened.has(file) &&
        (hits.has(file) || namesPath(command, file)) &&
        showsContent(shown, dir, file, names)
      ) {
        opened.add(file);
      }
    }
  }
  return [...opened].sort();
}
