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
// `rg -n` and `grep -n` begin a line with the path and the line number. Matched
// against one line at a time: over a whole output, odd line breaks make it slow.
const SEARCH_HIT = /^(?:\.\/)?([^:]+):\d+:/u;
const READS_DIFF = /pr-\d+\.diff|\.\.\/work\b/u;
// What rg, grep, cat -n and nl put before a line of the file.
const LINE_PREFIX = /^(?:[^:]+:)?\s*\d+[:\t -]\s*/u;
// How a listing may write a name: `./name`, `name/`.
const NAME_AROUND = /^\.\/|\/$/gu;
const MIN_LINE_LENGTH = 8;
// Stands for bytes that are no text. Two such names can look the same, and one
// of them can be a link, so neither is opened.
const UNREADABLE_NAME = "\uFFFD";

/**
 * The regular files below `dir`, relative to it, and the names of all files and
 * folders. Links are not followed.
 */
function listFiles(dir, late) {
  const files = [];
  const names = new Set();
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
      names.add(path);
      names.add(entry.name);
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  return { files, names };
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
function readOutput(output, dir) {
  const lines = new Set();
  const hits = new Set();
  for (const text of output.split("\n")) {
    lines.add(text.trim());
    lines.add(text.replace(LINE_PREFIX, "").trim());
    const hit = SEARCH_HIT.exec(text);
    if (hit) hits.add(hit[1].replace(`${dir}/`, ""));
  }
  return { hits, lines };
}

/**
 * Whether a line of the file is in the output, or all of them when every line is
 * short. A line that is the name of a file or folder proves nothing, because a
 * listing shows it too.
 */
function showsContent(lines, dir, path, names) {
  let content;
  try {
    const file = join(dir, path);
    if (statSync(file).size > MAX_FILE_BYTES) return false;
    content = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const telling = content
    .split("\n")
    .map((text) => text.trim())
    .filter((line) => {
      const name = line.replace(NAME_AROUND, "");
      return line !== "" && !names.has(name) && !path.includes(line);
    });
  const long = telling.filter((line) => line.length >= MIN_LINE_LENGTH);
  return long.length > 0
    ? long.some((line) => lines.has(line))
    : telling.length > 0 && telling.every((line) => lines.has(line));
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
  const { files, names } = listFiles(dir, late);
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
    const { hits, lines } = readOutput(output, dir);
    for (const file of files) {
      if (late()) return [...opened].sort();
      if (
        !opened.has(file) &&
        (hits.has(file) || namesPath(command, file)) &&
        showsContent(lines, dir, file, names)
      ) {
        opened.add(file);
      }
    }
  }
  return [...opened].sort();
}
