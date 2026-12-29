// What a Codex review did, read from the events of `codex exec --json`.
// A file counts as opened only when a command that does nothing else printed
// it. Searches, lists of files, loops, globs, pipes and joined commands never
// count: their output or status does not say that this file was read. Neither
// does a relative path, because the events do not say where a command ran.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const MAX_COMMAND_CHARACTERS = 4096;
const MAX_BLANK_FILE_BYTES = 4096;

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

/** The error that ended the run, as in `errorMessages`, else an empty text. */
export function fatalError(events) {
  let message = "";
  for (const { error, type } of parsedEvents(events)) {
    if (type === "turn.failed")
      message = `ERROR: ${String(error?.message ?? "").replaceAll("\n", " ")}`;
    else if (type === "turn.completed") message = "";
  }
  return message;
}

/** Whether the model got far enough to start a command or to end its turn. */
export function usedAllowance(events) {
  for (const { item, type } of parsedEvents(events)) {
    if (type === "turn.completed" || item?.type === "command_execution")
      return true;
  }
  return false;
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

// Codex reports `/bin/bash -lc '…'`, or "…" with these characters escaped.
const SHELL_CALL =
  /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:'([^']*)'|"((?:[^"\\]|\\[\s\S])*)")$/u;
const ESCAPED = /\\([$`"\\])/gu;

/** The text that the shell ran, or nothing when it is quoted in another way. */
function shellText(command) {
  const [, single, double] = SHELL_CALL.exec(command) ?? [];
  return single ?? double?.replace(ESCAPED, "$1");
}

const RANGES = String.raw`(?:'[\d,;$p ]+'|"[\d,;p ]+"|[\d,p]+)`;
const PART = String.raw`(?:sed -n ${RANGES}|(?:head|tail)(?: -n ?\d+| -\d+)?)`;
const PATH = String.raw`(?:'([^'\n]+)'|"([^"$\x60\\\n]+)"|([\w./@][\w./@+:,=-]*))`;
// One file, whole or in part, and nothing else in the command.
const ONE_FILE = new RegExp(
  String.raw`^\s*(?:cat(?: -n)?|nl(?: -ba)?|${PART}) ${PATH}\s*$`,
  "u"
);

/** The path below `dir` of a regular file reached without a link, else nothing. */
function fileBelow(dir, name) {
  const path = relative(dir, name);
  if (!isAbsolute(name) || path.startsWith("..")) return null;
  try {
    const file = join(dir, path);
    const regular = lstatSync(file).isFile();
    return regular && realpathSync(file) === join(realpathSync(dir), path)
      ? path
      : null;
  } catch {
    return null;
  }
}

/** A file without text, such as an empty `__init__.py`: opening it prints none. */
const isBlank = (file) =>
  lstatSync(file).size <= MAX_BLANK_FILE_BYTES &&
  readFileSync(file, "utf8").trim() === "";

/**
 * The files of the copy that codex opened, each with a command of its own. It
 * does not show that codex read them to the end.
 */
export function openedFiles(events, { dir }) {
  const opened = new Set();
  for (const item of completedCommands(events)) {
    const command = String(item.command);
    if (item.exit_code !== 0 || command.length > MAX_COMMAND_CHARACTERS) {
      continue;
    }
    const [, single, double, plain] =
      ONE_FILE.exec(shellText(command) ?? "") ?? [];
    const name = single ?? double ?? plain;
    const path = name && fileBelow(dir, name);
    const printed = String(item.aggregated_output ?? "").trim() !== "";
    if (path && (printed || isBlank(join(dir, path)))) opened.add(path);
  }
  return [...opened].sort();
}

/** What a request must say, because of the rule above. */
export const HOW_TO_OPEN =
  "Open each changed source file with a command of its own that names that one file by its absolute path and does nothing else, such as `cat '/absolute/path/to/file'` or `sed -n '1,200p' '/absolute/path/to/file'`. Only such a command counts as opening a file: a relative path, a search, a pipe, a loop, a glob, a list of files or several commands joined in one do not, though you may use them as well. An answer is discarded when no changed source file was opened this way, and instruction files such as AGENTS.md do not count.";

// Agent instructions and config an agent CLI may load from its working
// directory, at any depth.
export const INSTRUCTION_PATH =
  /(?:^|\/)(?:(?:AGENTS(?:\.override)?|CLAUDE)\.md$|\.codex\/|\.agents\/)/u;
/** The paths from `git diff --name-only -z --no-renames`. */
export const changedPaths = (output) =>
  String(output ?? "")
    .split("\0")
    .filter(Boolean);

/**
 * Whether these opened files can carry a review of this change: one of them has
 * to be a changed source file. A change that leaves none in the copy, such as one
 * of deletions, needs another source file. Instruction files, which every review
 * reads, count only when nothing else was changed. `changed` comes from Git, not
 * from the text of the diff: a changed file can hold text that looks like one.
 */
export function hasReadSource(files, changed, dir) {
  const isSource = (path) => !INSTRUCTION_PATH.test(path);
  if (changed.length > 0 && !changed.some(isSource)) return files.length > 0;
  const present = new Set(
    changed.filter((path) => isSource(path) && fileBelow(dir, join(dir, path)))
  );
  return files.some(present.size > 0 ? (path) => present.has(path) : isSource);
}
