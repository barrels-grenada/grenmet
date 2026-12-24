import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SIZE =
  /\b(?:text|leading)-((?:body|heading|label|caption|nav|micro)(?:-(?:sm|base|md|lg|xl|xs))?)(?![\w-])/gu;
const TOKEN = /--(?:text|leading)-([a-z-]+):/gu;

const tokens = new Set(
  [
    ...readFileSync(
      join(process.cwd(), "../../../packages/ui/src/styles/globals.css"),
      "utf8"
    ).matchAll(TOKEN),
  ].map(([, name]) => name)
);

/** A size that does not exist is silently ignored, and the text keeps its parent's size. */
it("uses only text sizes that exist", () => {
  const unknown = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) =>
      [...readFileSync(join("src", file), "utf8").matchAll(SIZE)]
        .filter(([, name]) => !tokens.has(name))
        .map(([size]) => `${file}: ${size}`)
    );
  expect(tokens.size).toBeGreaterThan(5);
  expect(unknown).toEqual([]);
});
