import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = join(import.meta.dirname, "../..");
const CODE = /(?<!\.test)\.tsx?$/u;
const SERVER_ACTIONS = /^\s*"use server";/mu;
const WHOLE_FILE = /^"use server";/u;
const EXPORTED = /export (?:default )?(?:async function|const) (\w+)/gu;
const TAKES_ACCOUNT = /\(([^)]*,\s*)?account: string \| null\s*\)/u;
const CHECKS_ACCOUNT =
  /runDeskAction\(\s*"\w+",\s*account,|refusedAccount\(account, gate\)/u;

/** Every call names the account last: `someAction(..., pageAccount())`. */
const NAMES_ACCOUNT = /pageAccount\(\),?\s*\)$/u;

/** The text of a call from its name to the bracket that closes it. */
function callAt(text: string, start: number): string {
  let depth = 0;
  for (let end = text.indexOf("(", start); end < text.length; end += 1) {
    if (text[end] === "(") depth += 1;
    if (text[end] === ")") depth -= 1;
    if (depth === 0) return text.slice(start, end + 1);
  }
  return text.slice(start);
}

/** Advice worked out from the values given; nothing is saved or signed. */
const SAVES_NOTHING = new Set(["suggestIbfAction"]);

const files = readdirSync(SOURCE, { encoding: "utf8", recursive: true })
  .filter((file) => CODE.test(file))
  .map((file) => ({ file, text: readFileSync(join(SOURCE, file), "utf8") }))
  .filter(({ text }) => SERVER_ACTIONS.test(text));

const actions = files
  .flatMap(({ file, text }) => {
    const found = [...text.matchAll(EXPORTED)];
    return found.map((match, index) => ({
      body: text.slice(match.index, found[index + 1]?.index),
      file,
      name: match[1] ?? "",
    }));
  })
  .filter(({ name }) => !SAVES_NOTHING.has(name));

describe("server actions of the desk", () => {
  it("stand in files of their own, where the next test finds them", () => {
    const elsewhere = files.filter(({ text }) => !WHOLE_FILE.test(text));
    expect(elsewhere.map(({ file }) => file)).toEqual([]);
  });

  it("are found", () => {
    expect(actions.length).toBeGreaterThanOrEqual(15);
  });

  it.each(actions)(
    "$name takes and checks the account of the page",
    ({ body }) => {
      expect(body).toMatch(TAKES_ACCOUNT);
      expect(body).toMatch(CHECKS_ACCOUNT);
    }
  );
});

describe("callers of these actions", () => {
  const names = new Set(actions.map(({ name }) => name));
  const CALL = new RegExp(`\\b(${[...names].join("|")})\\(`, "gu");
  const calls = readdirSync(SOURCE, { encoding: "utf8", recursive: true })
    .filter((file) => file.endsWith(".tsx") && CODE.test(file))
    .flatMap((file) => {
      const text = readFileSync(join(SOURCE, file), "utf8");
      return [...text.matchAll(CALL)].map((match) => ({
        call: callAt(text, match.index),
        file,
        name: match[1],
      }));
    });

  it("are found", () => {
    expect(new Set(calls.map(({ name }) => name))).toEqual(names);
  });

  it.each(calls)("$file names the account in $name", ({ call }) => {
    expect(call).toMatch(NAMES_ACCOUNT);
  });
});
