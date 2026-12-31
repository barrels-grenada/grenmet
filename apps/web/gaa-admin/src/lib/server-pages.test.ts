import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const SOURCE = path.resolve(import.meta.dirname, "..");
const PAGE = /(?:^|\/)(?:page|layout)\.tsx$/u;
const CLIENT = /^\s*"use client"/u;
const IMPORT = /import \{(?<names>[^}]*)\} from "(?<from>[^"]+)"/gu;
const FUNCTION_NAME = /^[a-z]/u;

const read = (file: string) => readFileSync(file, "utf8");

function fileOf(page: string, from: string): string | undefined {
  const base = from.startsWith("@/")
    ? path.join(SOURCE, from.slice(2))
    : path.resolve(path.dirname(page), from);
  return [".tsx", ".ts", "/index.tsx", "/index.ts"]
    .map((end) => base + end)
    .find((file) => existsSync(file));
}

/** What a server page takes from a browser file and is not a component or a type. */
function functionsFromClient(page: string): string[] {
  return [...read(page).matchAll(IMPORT)].flatMap(({ groups }) => {
    const from = groups?.from ?? "";
    if (!(from.startsWith("@/") || from.startsWith("."))) return [];
    const file = fileOf(page, from);
    if (!(file && CLIENT.test(read(file)))) return [];
    return (groups?.names ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => FUNCTION_NAME.test(name) && !name.startsWith("type "));
  });
}

/** Next.js refuses such a call only when the page is opened: no build or type check does. */
it("calls no function of a browser file from a server page", () => {
  const found = readdirSync(SOURCE, { encoding: "utf8", recursive: true })
    .filter((name) => PAGE.test(name))
    .map((name) => path.join(SOURCE, name))
    .filter((page) => !CLIENT.test(read(page)))
    .flatMap((page) =>
      functionsFromClient(page).map(
        (name) => `${path.relative(SOURCE, page)}: ${name}`
      )
    );
  expect(found).toEqual([]);
});
