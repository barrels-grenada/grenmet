import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as words from "./app-words.ts";

const { APP_WORDS } = words;
const exported = Object.fromEntries(Object.entries(words));
const ENDS_IN_SOURCE = /["'`<{]$/u;

// The words the staging journeys look for are tied to the app source that
// writes them (#1634). The table is tests/staging/app-words.ts.

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const FIX = "change it in tests/staging/app-words.ts in the same pull request";

const squash = (text) => text.replace(/\s+/gu, " ").trim();

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//gu;
// A line comment starts a line or follows a space, so a URL is not cut.
const LINE_COMMENT = /(^|\s)\/\/.*$/gmu;
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;

/** The file's code, without its comments (comments are not shown to anyone). */
function stripComments(file, text) {
  if (!CODE_FILE.test(file)) return text;
  return text.replace(BLOCK_COMMENT, " ").replace(LINE_COMMENT, "$1");
}

const sourceCache = new Map();
function sourceOf(file) {
  if (!sourceCache.has(file)) {
    const text = readFileSync(join(root, file), "utf8");
    sourceCache.set(file, squash(stripComments(file, text)));
  }
  return sourceCache.get(file);
}

// The journeys: every tests/staging/*.ts file that is not the table or a test.
const journeyFiles = readdirSync(here).filter(
  (name) => name.endsWith(".ts") && name !== "app-words.ts"
);
const journeyCode = new Map(
  journeyFiles.map((name) => [
    name,
    stripComments(name, readFileSync(join(here, name), "utf8")),
  ])
);

const journeyLabel = (name) =>
  name.endsWith(".spec.ts") ? name.slice(0, -".spec.ts".length) : name;

/** The journeys that use the constant, found by its name. */
function journeysOf(name) {
  const used = new RegExp(`\\b${name}\\b`, "u");
  return [...journeyCode]
    .filter(([, code]) => used.test(code))
    .map(([file]) => journeyLabel(file));
}

const show = (pattern) =>
  typeof pattern === "string" ? JSON.stringify(pattern) : String(pattern);

const sentence = (word) =>
  `The staging journey ${journeysOf(word.name).join(", ")} looks for ${show(word.pattern)} (${word.name})`;

// Where the source separates the text a page shows from the code around it.
const SYNTAX = /["`<>{}=]/u;

const matches = (pattern, shown) =>
  typeof pattern === "string" ? shown.includes(pattern) : pattern.test(shown);

test("every word a staging journey looks for is still written in its app source", () => {
  const problems = [];
  for (const word of APP_WORDS) {
    for (const { file, text } of word.sources) {
      const found = sourceOf(file).split(squash(text)).length - 1;
      if (found === 0) {
        problems.push(
          `${sentence(word)}, but ${file} no longer says "${text}"; ${FIX}.`
        );
      } else if (found > 1) {
        problems.push(
          `${sentence(word)}, but "${text}" stands ${found} times in ${file}, so a change to one of them would not be noticed; ${FIX} with a text that stands once.`
        );
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("every exported word has an entry, and a journey that uses it", () => {
  const tied = new Set(APP_WORDS.map((word) => word.name));
  const problems = [];
  for (const [name, value] of Object.entries(words)) {
    if (name === "APP_WORDS") continue;
    if (!(value instanceof RegExp || typeof value === "string")) continue;
    if (!tied.has(name)) {
      problems.push(
        `${name} has no entry in APP_WORDS (tests/staging/app-words.ts); add its app source file and the text there.`
      );
    } else if (journeysOf(name).length === 0) {
      problems.push(
        `${name} is used by no staging journey; remove it from tests/staging/app-words.ts.`
      );
    }
  }
  const values = new Set(Object.keys(words));
  for (const word of APP_WORDS) {
    if (!values.has(word.name)) {
      problems.push(`${word.name} in APP_WORDS is not an export of its own.`);
    }
    if (exported[word.name] !== word.pattern) {
      problems.push(`${word.name} in APP_WORDS holds another pattern.`);
    }
  }
  assert.deepEqual(problems, []);
});

test("a pattern that ends the text ends it in the source too", () => {
  // A pattern ending with `$` matches the whole text, so the tied text must
  // include what ends it in the source (a quote, a backtick, `<` or `{`):
  // a longer label would otherwise still pass.
  const problems = [];
  for (const word of APP_WORDS) {
    if (!(word.pattern instanceof RegExp)) continue;
    if (!word.pattern.source.endsWith("$")) continue;
    for (const { file, text } of word.sources) {
      if (!ENDS_IN_SOURCE.test(text)) {
        problems.push(
          `${sentence(word)} to end the text, but the text tied in ${file} ("${text}") does not include what ends it in the source (a quote, a backtick, "<" or "{"); ${FIX}.`
        );
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("every pattern matches what its page shows", () => {
  const problems = [];
  for (const word of APP_WORDS) {
    const miss = (file, shown) =>
      problems.push(
        `${sentence(word)}, which does not match "${shown}" (${file}); ${FIX}.`
      );
    if (word.shown) {
      for (const shown of word.shown) {
        if (!matches(word.pattern, shown)) miss("the example", shown);
      }
      continue;
    }
    // No example: the text tied in the source must hold it as it stands.
    for (const { file, text } of word.sources) {
      const parts = text.split(SYNTAX).map((part) => part.trim());
      if (!parts.some((part) => matches(word.pattern, part))) miss(file, text);
    }
  }
  assert.deepEqual(problems, []);
});

// Files that still define word patterns or plain-string names of their own,
// and how many. The list can only shrink: a file not listed here must hold
// none, a listed file must not gain one, and a file that has none left must
// leave the list. Patterns for URLs, hosts, ids and numbers are not counted.
const OWN_WORDS = {
  // Parked products: another change decides how their journeys are handled.
  "bookings-front-door.signed-in.spec.ts": 1,
  "bookings-front-door.spec.ts": 2,
  "events-signed-out.spec.ts": 2,
  "games-bingo.spec.ts": 4,
  "printix-rehearsal.spec.ts": 34,
  "products.spec.ts": 5,
  "salesbus-today.spec.ts": 4,
  "shopkeeper-sale.spec.ts": 22,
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

// Plain strings a locator looks for: a role's name, a text, a label, a
// placeholder, a filter and a text assertion.
const QUOTE = "[\"'`]";
const PLAIN_STRINGS = [
  new RegExp(
    `getByRole\\(\\s*${QUOTE}[^"'\`]*${QUOTE}\\s*,\\s*\\{[^}]*?\\bname:\\s*${QUOTE}`,
    "gu"
  ),
  new RegExp(`getBy(?:Text|Label|Placeholder)\\(\\s*${QUOTE}`, "gu"),
  new RegExp(`\\bhasText:\\s*${QUOTE}`, "gu"),
  new RegExp(`to(?:Have|Contain)Text\\(\\s*${QUOTE}`, "gu"),
];

function countOwnWords(code) {
  let count = (code.match(WORD_PATTERN) ?? []).length;
  for (const plain of PLAIN_STRINGS) {
    count += (code.match(plain) ?? []).length;
  }
  return count;
}

test("a staging journey defines no word of its own", () => {
  const found = {};
  for (const [name, code] of journeyCode) {
    const scanned =
      name.endsWith(".spec.ts") || name === "staging.ts" || name === "sites.ts";
    if (!scanned) continue;
    const count = countOwnWords(code);
    if (count > 0) found[name] = count;
  }
  const problems = [];
  for (const [name, count] of Object.entries(found)) {
    const allowed = OWN_WORDS[name] ?? 0;
    if (count > allowed) {
      problems.push(
        `${name} defines ${count - allowed} word(s) of its own (a pattern or a plain string for a name or a text); import them from tests/staging/app-words.ts and add the text and its app source file there.`
      );
    }
  }
  for (const [name, allowed] of Object.entries(OWN_WORDS)) {
    if (allowed > 0 && !(name in found)) {
      problems.push(
        `${name} no longer defines words of its own; remove it from OWN_WORDS in tests/staging/app-words.test.mjs.`
      );
    }
  }
  assert.deepEqual(problems, []);
});
