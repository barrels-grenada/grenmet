import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_SECTIONS } from "@barrelsgd/gms/home-sections";
import { expect, it } from "vitest";

const HERE = import.meta.dirname;
const SOURCES = readdirSync(HERE)
  .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
  .map((name) => readFileSync(join(HERE, name), "utf8"))
  .join("\n");

// An editor hides a section in a hurricane. A key that no section asks for would do nothing.
it.each(HOME_SECTIONS.map(({ value }) => value))(
  "asks before it draws the section %s",
  (key) => {
    expect(SOURCES).toContain(`isSectionHidden("${key}")`);
  }
);
