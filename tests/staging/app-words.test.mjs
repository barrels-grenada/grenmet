import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as words from "./app-words.ts";

const { APP_WORDS } = words;

// The words the staging journeys look for are tied to the app source that
// writes them (#1634). The table is tests/staging/app-words.ts.

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const FIX = "change it in tests/staging/app-words.ts in the same pull request";

const squash = (text) => text.replace(/\s+/gu, " ").trim();

test("every word a staging journey looks for is still written in its app source", () => {
  const missing = [];
  for (const word of APP_WORDS) {
    for (const { file, text } of word.sources) {
      const source = squash(readFileSync(join(root, file), "utf8"));
      if (!source.includes(squash(text))) {
        missing.push(
          `The staging journey ${word.journeys.join(", ")} looks for ${word.pattern} (${word.name}), but ${file} no longer says "${text}"; ${FIX}.`
        );
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("every exported pattern is tied to its app source", () => {
  const tied = new Set(APP_WORDS.map((word) => word.pattern));
  const untied = Object.entries(words)
    .filter(([, value]) => value instanceof RegExp && !tied.has(value))
    .map(
      ([name]) =>
        `${name} has no entry in APP_WORDS (tests/staging/app-words.ts); add its app source file and the text there.`
    );
  assert.deepEqual(untied, []);
});

test("every pattern matches what its example page shows", () => {
  const unmatched = [];
  for (const word of APP_WORDS) {
    assert.ok(word.shown.length > 0, `${word.name} has no example`);
    for (const shown of word.shown) {
      if (!word.pattern.test(shown)) {
        unmatched.push(
          `The staging journey ${word.journeys.join(", ")} looks for ${word.pattern} (${word.name}), which does not match the shown text "${shown}"; ${FIX}.`
        );
      }
    }
  }
  assert.deepEqual(unmatched, []);
});

// Files that still define word patterns of their own, and how many. The list
// can only shrink: a file not listed here must hold none, a listed file must
// not gain one, and a file that has none left must leave the list. Patterns
// for URLs, hosts, ids and numbers carry no `i` flag or sit in the allowlist
// of console messages, and are not counted.
const OWN_WORDS = {
  // Parked products: another change decides how their journeys are handled.
  "bookings-front-door.signed-in.spec.ts": 1,
  "bookings-front-door.spec.ts": 1,
  "events-signed-out.spec.ts": 2,
  "games-bingo.spec.ts": 4,
  "products.spec.ts": 5,
  "salesbus-today.spec.ts": 3,
  "shopkeeper-sale.spec.ts": 18,
  // Not in this change's scope yet.
  "workers-body-limit.spec.ts": 1,
  // The page titles of barrels.gd, Commit, Babydoll and Elections (the sites
  // that have no staging host), a content type and the analytics hosts.
  "sites.ts": 9,
};

// A regular expression literal with the `i` flag is a word pattern: word
// patterns match without case, URLs and hosts do not.
const WORD_PATTERN =
  /(?<![\w"'`)\]/\\.])\/(?![/*])(?:[^/\n\\]|\\.)+\/[dgmsuvy]*i[dgmsuvy]*(?!\w)/gu;

const LINE_COMMENT = /(^|\s)\/\/.*$/u;
const BLOCK_COMMENT_LINE = /^\s*(\*|\/\*)/u;

function countOwnWords(text) {
  let count = 0;
  for (const line of text.split("\n")) {
    const code = line.replace(LINE_COMMENT, "");
    if (BLOCK_COMMENT_LINE.test(code)) continue;
    count += (code.match(WORD_PATTERN) ?? []).length;
  }
  return count;
}

test("a staging journey defines no word pattern of its own", () => {
  const found = {};
  for (const name of readdirSync(here)) {
    const scanned =
      name.endsWith(".spec.ts") || name === "staging.ts" || name === "sites.ts";
    if (!scanned) continue;
    const count = countOwnWords(readFileSync(join(here, name), "utf8"));
    if (count > 0) found[name] = count;
  }
  const problems = [];
  for (const [name, count] of Object.entries(found)) {
    const allowed = OWN_WORDS[name] ?? 0;
    if (count > allowed) {
      problems.push(
        `${name} defines ${count - allowed} word pattern(s) of its own; import them from tests/staging/app-words.ts and add the text and its app source file there.`
      );
    }
  }
  for (const [name, allowed] of Object.entries(OWN_WORDS)) {
    if (allowed > 0 && !(name in found)) {
      problems.push(
        `${name} no longer defines word patterns of its own; remove it from OWN_WORDS in tests/staging/app-words.test.mjs.`
      );
    }
  }
  assert.deepEqual(problems, []);
});
