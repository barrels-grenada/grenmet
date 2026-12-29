// What a Codex review did, read from the events of `codex exec --json`.
// A file counts as read only when a command that prints files named it and a
// line of it is in the output. The files are untrusted PR content, and a review
// may be given a real checkout: only paths that a command named are opened, no
// link is followed, and what is compared is limited in size and time.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, normalize, relative } from "node:path";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_CHARACTERS = 1024 * 1024;
const MAX_COMMAND_CHARACTERS = 64 * 1024;
const COMPARE_BUDGET_MS = 20_000;
const MIN_LINE_LENGTH = 8;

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

// ------------------------------------------------------------ the command line

// One piece of shell text: '…', "…", an escaped character, an operator, blanks,
// or plain characters. A quote that never closes is taken as plain text.
const PIECE =
  /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])|([;|&()\n]+)|([^\S\n]+)|([^\s;|&()'"\\]+|['"\\])/gu;
const ESCAPED = /\\([$`"\\])/gu;

/** The simple commands of a shell line, each as its words without quotes. */
function simpleCommands(text) {
  const commands = [[]];
  let word = null;
  const endWord = () => {
    if (word !== null) commands.at(-1).push(word);
    word = null;
  };
  for (const piece of text.matchAll(PIECE)) {
    const [, single, double, escaped, operator, blank, plain] = piece;
    if (operator !== undefined) {
      endWord();
      commands.push([]);
    } else if (blank === undefined) {
      word =
        (word ?? "") +
        (single ?? double?.replace(ESCAPED, "$1") ?? escaped ?? plain);
    } else {
      endWord();
    }
  }
  endWord();
  return commands.filter((words) => words.length > 0);
}

const SHELLS = new Set(["bash", "sh", "zsh"]);
const SHELL_SCRIPT = /^-l?c$/u;
const KEYWORDS = new Set(["do", "then", "else", "{", "!", "time"]);

/** The simple commands that ran, also when a shell was given them as one text. */
function ranCommands(command) {
  const commands = simpleCommands(command);
  const [program, flag, script] = commands[0] ?? [];
  const inner =
    SHELLS.has(basename(program ?? "")) && SHELL_SCRIPT.test(flag ?? "");
  return (inner ? simpleCommands(script ?? "") : commands).map((words) => {
    const start = words.findIndex((word) => !KEYWORDS.has(word));
    return start === -1 ? [] : words.slice(start);
  });
}

// Programs that print the text of the files they are given.
const PRINTERS = new Set(["awk", "bat", "cat", "head", "nl", "sed", "tail"]);
// These print it too, after a pattern, unless an option asks for something else.
const SEARCHES = new Set(["egrep", "fgrep", "grep", "rg"]);
const PRINTS_NO_TEXT =
  /^(?:--files.*|--count.*|--quiet|--type-list|-[a-zA-Z]*[clLq][a-zA-Z]*)$/u;
const GIVES_PATTERN = /^(?:-[ef]|--regexp.*|--file(?:=.*)?)$/u;

/** The words of a command that can be files whose text it prints, else none. */
function printedFiles([program, ...words]) {
  const name = basename(program ?? "");
  if (PRINTERS.has(name)) return words;
  if (!SEARCHES.has(name) || words.some((word) => PRINTS_NO_TEXT.test(word))) {
    return [];
  }
  if (words.some((word) => GIVES_PATTERN.test(word))) return words;
  const pattern = words.findIndex((word) => !word.startsWith("-"));
  return pattern === -1 ? [] : words.toSpliced(pattern, 1);
}

// ------------------------------------------------------------------- the files

/** The path below `dir` that a word names from `folder`, else nothing. */
function pathBelow(dir, folder, word) {
  const path = isAbsolute(word)
    ? relative(dir, normalize(word))
    : normalize(join(folder, word));
  return path === "" || path === "." || path.startsWith("..") ? null : path;
}

/** The lines of a regular file of the copy, else nothing. No link is followed. */
function linesOf(dir, path) {
  try {
    const file = join(dir, path);
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.size > MAX_FILE_BYTES ||
      realpathSync(file) !== join(realpathSync(dir), path)
    ) {
      return null;
    }
    const lines = readFileSync(file, "utf8").split("\n");
    return new Set(lines.map((line) => line.trim()).filter(Boolean));
  } catch {
    return null;
  }
}

// What rg, grep, cat -n and nl put before a line of the file.
const LINE_PREFIX = /^(?:[^:]+:)?\s*\d+[:\t -]\s*/u;
// `rg -n` and `grep -n` put the path first when they search several files.
const SEARCH_HIT = /^([^:]+):\d+:(.*)$/u;

/** The lines of an output, and per path those that a search puts after it. */
function readOutput(output) {
  const lines = new Set();
  const hits = new Map();
  for (const text of output.split("\n")) {
    lines.add(text.trim());
    lines.add(text.replace(LINE_PREFIX, "").trim());
    const [, path, found] = SEARCH_HIT.exec(text) ?? [];
    if (path !== undefined) {
      if (!hits.has(path)) hits.set(path, new Set());
      hits.get(path).add(found.trim());
    }
  }
  return { hits, lines };
}

/** What the commands of one line print: the paths named, and where it searched. */
function readingOf(commands, dir) {
  const searched = new Set();
  const paths = new Set();
  const words = [];
  let folder = "";
  for (const command of commands) {
    if (command[0] === "cd") {
      folder = pathBelow(dir, folder, command[1] ?? "") ?? "";
      continue;
    }
    const printed = printedFiles(command);
    if (printed.length === 0) continue;
    if (SEARCHES.has(basename(command[0]))) searched.add(folder);
    for (const word of printed) {
      words.push(word);
      const path = pathBelow(dir, folder, word);
      if (path) paths.add(path);
    }
  }
  return { paths, searched, words };
}

/**
 * Whether the output holds a line of this file that no other file named by the
 * same command has. A file of short lines only must be there in full.
 */
function isShown(own, others, lines) {
  const telling = [...own].filter(
    (line) => !others.some((other) => other.has(line))
  );
  const long = telling.filter((line) => line.length >= MIN_LINE_LENGTH);
  return long.length > 0
    ? long.some((line) => lines.has(line))
    : telling.length > 0 && telling.every((line) => lines.has(line));
}

/** The files whose path and line a search printed, searched from a folder. */
function filesHit({ hits, searched }, dir, late) {
  const read = [];
  for (const folder of searched) {
    for (const [name, found] of hits) {
      if (late()) return read;
      const path = pathBelow(dir, folder, name);
      const own = path && linesOf(dir, path);
      if (own && [...found].some((line) => own.has(line))) read.push(path);
    }
  }
  return read;
}

/** The files that one command line read, by the text in its output. */
function filesRead({ paths, searched }, output, dir, late) {
  const { hits, lines } = readOutput(output);
  const read = [];
  const named = new Map();
  for (const path of paths) {
    if (late()) return read;
    const own = linesOf(dir, path);
    if (own) named.set(path, own);
  }
  for (const [path, own] of named) {
    if (late()) return read;
    const others = [...named].filter(([other]) => other !== path);
    if (
      isShown(
        own,
        others.map(([, theirs]) => theirs),
        lines
      )
    ) {
      read.push(path);
    }
  }
  return [...read, ...filesHit({ hits, searched }, dir, late)];
}

const DIFF_FILE = /(?:^|\/)pr-\d+\.diff$/u;

/**
 * The files of the copy that codex read from. It does not show that codex read
 * them to the end. With `work`, the folder that holds the diff as a file, a
 * command that also prints the diff does not count: the text of a changed file
 * is in the diff too.
 */
export function openedFiles(
  events,
  { budgetMs = COMPARE_BUDGET_MS, dir, work }
) {
  const end = performance.now() + budgetMs;
  const late = () => performance.now() >= end;
  const opened = new Set();
  const printsDiff = (word) =>
    word.startsWith(work) ||
    DIFF_FILE.test(word) ||
    normalize(word).startsWith("../work");
  for (const item of completedCommands(events)) {
    if (late()) break;
    if (item.exit_code !== 0 || !item.aggregated_output) continue;
    const command = String(item.command);
    if (command.length > MAX_COMMAND_CHARACTERS) continue;
    const reading = readingOf(ranCommands(command), dir);
    if (work && reading.words.some(printsDiff)) continue;
    const output = String(item.aggregated_output);
    const shown = output.slice(0, MAX_OUTPUT_CHARACTERS);
    for (const path of filesRead(reading, shown, dir, late)) opened.add(path);
  }
  return [...opened].sort();
}

// Agent instructions and config an agent CLI may load from its working
// directory, at any depth.
export const INSTRUCTION_PATH =
  /(?:^|\/)(?:(?:AGENTS(?:\.override)?|CLAUDE)\.md$|\.codex\/|\.agents\/)/u;
const DIFF_HEADER = /^diff --git .*$/gmu;
const NEW_NAME = / b\/(.*)$/u;

/**
 * Whether these opened files can carry a review of this diff. Every review reads
 * the instruction files, so they count only when nothing else was changed.
 */
export function hasReadSource(files, diff) {
  const onlyInstructions = (diff.match(DIFF_HEADER) ?? []).every((header) =>
    INSTRUCTION_PATH.test(NEW_NAME.exec(header)?.[1] ?? "")
  );
  return files.some((path) => onlyInstructions || !INSTRUCTION_PATH.test(path));
}
