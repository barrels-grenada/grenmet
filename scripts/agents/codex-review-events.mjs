// What a Codex review did, read from the events of `codex exec --json`.
// The files are untrusted PR content, and a review may be given a real checkout:
// links are never followed, one file that cannot be read is passed over, and the
// size of what is compared and the time it may take are limited.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_OUTPUT_CHARACTERS = 1024 * 1024;
const MAX_COMMAND_CHARACTERS = 64 * 1024;
const MAX_LINES = 5000;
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
const MIN_LINE_LENGTH = 8;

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
      if (path === ".git") continue;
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

/** Whether text of the file is in the output: a listing shows only its name. */
function showsContent(output, dir, path, late) {
  let content;
  try {
    const file = join(dir, path);
    if (statSync(file).size > MAX_FILE_BYTES) return false;
    content = readFileSync(file, "utf8").trim();
  } catch {
    return false;
  }
  // A line that is part of the file's own name proves nothing.
  if (content === "" || path.includes(content)) return false;
  if (content.length < MIN_LINE_LENGTH) {
    return output.split("\n").includes(content);
  }
  if (output.includes(content)) return true;
  for (const text of content.split("\n", MAX_LINES)) {
    if (late()) return false;
    const line = text.trim();
    if (
      line.length >= MIN_LINE_LENGTH &&
      !path.includes(line) &&
      output.includes(line)
    ) {
      return true;
    }
  }
  return false;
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
    for (const file of files) {
      if (late()) return [...opened].sort();
      if (
        !opened.has(file) &&
        (hits.has(file) || namesPath(command, file)) &&
        showsContent(output, dir, file, late)
      ) {
        opened.add(file);
      }
    }
  }
  return [...opened].sort();
}
