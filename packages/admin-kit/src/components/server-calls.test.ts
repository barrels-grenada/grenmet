import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const IMPORT = /^import \{([^}]*)\} from "(\.[^"]+)";/gmu;
const FUNCTION = /(?:^|[\s,])[a-z]\w*/u;
const CLIENT = /^"use client";/u;
const read = (file: string) =>
  readFileSync(path.join(import.meta.dirname, file), "utf8");

/** Only a page that is opened shows this fault: types, tests and builds pass. */
it("the shell, which the server renders, calls no function of a client file", () => {
  const shell = read("admin-shell-frame.tsx");
  expect(shell).not.toMatch(CLIENT);
  const called = [...shell.matchAll(IMPORT)]
    .filter(([, names = ""]) => FUNCTION.test(names))
    .map(([, , from]) => `${from}`);
  expect(called).toContain("../lib/sign-out");
  for (const from of called) {
    const file = from.startsWith("../lib/") ? `${from}.ts` : `${from}.tsx`;
    expect(read(file), from).not.toMatch(CLIENT);
  }
});
