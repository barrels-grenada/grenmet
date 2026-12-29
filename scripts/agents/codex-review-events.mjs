// What a Codex review did, read from the events of `codex exec --json`. Both
// reviews use it: codex-pr-review.mjs (by hand) and codex-review.mjs (automatic).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/** How many commands of the review worked and failed, from `codex exec --json`. */
export function countCommands(events) {
  const count = { failed: 0, worked: 0 };
  for (const line of String(events ?? "").split("\n")) {
    try {
      const { item, type } = JSON.parse(line);
      if (type === "item.completed" && item?.type === "command_execution") {
        count[item.exit_code === 0 ? "worked" : "failed"]++;
      }
    } catch {
      // Not an event.
    }
  }
  return count;
}

const QUOTING = /["'\\]/gu;
const HERE = /(?<![\w.])\.\//gu;
const PATH_CHARACTER = /[\w./-]/u;
// `rg -n` and `grep -n` begin a line with the path and the line number.
const SEARCH_HIT = /^(?:\.\/)?([^:\n]+):\d+:/gmu;
const READS_DIFF = /pr-\d+\.diff|\.\.\/work\b/u;
const MIN_LINE_LENGTH = 8;

/** Whether the text holds this path itself, not a longer one around it. */
function namesPath(text, path) {
  for (
    let at = text.indexOf(path);
    at !== -1;
    at = text.indexOf(path, at + 1)
  ) {
    const around = `${text[at - 1] ?? " "}${text[at + path.length] ?? " "}`;
    if (!PATH_CHARACTER.test(around)) return true;
  }
  return false;
}

/** Whether text of the file is in the output: a listing shows only its name. */
function showsContent(output, file) {
  const content = readFileSync(file, "utf8").trim();
  if (content === "") return false;
  if (content.length < MIN_LINE_LENGTH) {
    return output.split("\n").includes(content);
  }
  return (
    output.includes(content) ||
    content
      .split("\n")
      .map((line) => line.trim())
      .some((line) => line.length >= MIN_LINE_LENGTH && output.includes(line))
  );
}

/**
 * The files of the copy that a working command named and whose text is in its
 * output. It shows that codex read from them, not that it read them to the end.
 * A command that also names the folder of the diff does not count: the text of
 * a changed file is in the diff too.
 */
export function openedFiles(events, { dir, work }) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)));
  const opened = new Set();
  for (const line of String(events ?? "").split("\n")) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const { item, type } = event ?? {};
    if (
      type !== "item.completed" ||
      item?.type !== "command_execution" ||
      item.exit_code !== 0 ||
      !item.aggregated_output ||
      READS_DIFF.test(item.command) ||
      String(item.command).includes(work)
    ) {
      continue;
    }
    const output = item.aggregated_output;
    const command = String(item.command)
      .replaceAll(QUOTING, "")
      .replaceAll(`${dir}/`, "")
      .replaceAll(HERE, "");
    const hits = new Set(
      [...output.matchAll(SEARCH_HIT)].map(([, path]) =>
        path.replace(`${dir}/`, "")
      )
    );
    for (const file of files) {
      if (
        !opened.has(file) &&
        (hits.has(file) || namesPath(command, file)) &&
        showsContent(output, join(dir, file))
      ) {
        opened.add(file);
      }
    }
  }
  return [...opened].sort();
}
