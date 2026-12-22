import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Faults the page scrape has put on the live site before: one paragraph pasted
// over and over, and links with an encoded space at the end of the address.
const contentDir = path.resolve(import.meta.dirname, "../../content");
const PARAGRAPH_BREAK = /\n\s*\n/u;
const TRAILING_SPACE_LINK = "%20)";
const LONG_PARAGRAPH = 80;
const TOO_MANY = 3;

const files = readdirSync(contentDir, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".mdx"))
  .map((name) => ({
    name,
    text: readFileSync(path.join(contentDir, name), "utf8"),
  }));

function repeatedParagraphs(text: string): string[] {
  const counts = new Map<string, number>();
  for (const paragraph of text.split(PARAGRAPH_BREAK)) {
    const trimmed = paragraph.trim();
    if (trimmed.length > LONG_PARAGRAPH) {
      counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
    }
  }
  return [...counts]
    .filter(([, count]) => count >= TOO_MANY)
    .map(([paragraph]) => paragraph);
}

describe("site content", () => {
  it("finds the content files", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("does not paste one long paragraph three times in a page", () => {
    const offenders = files.flatMap((file) =>
      repeatedParagraphs(file.text).map(
        (paragraph) => `${file.name}: ${paragraph.slice(0, 60)}`
      )
    );
    expect(offenders).toEqual([]);
  });

  it("has no link ending in an encoded space", () => {
    const offenders = files
      .filter((file) => file.text.includes(TRAILING_SPACE_LINK))
      .map((file) => file.name);
    expect(offenders).toEqual([]);
  });
});
