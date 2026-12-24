import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The card, the page column and the small capitals are parts with a name in
 * `app/globals.css`. A page that writes one out by hand drifts from the others
 * the next time the part changes (owner, 23 Dec 2026).
 */
const PARTS = [
  { part: "ui-card", byHand: /bg-gm-surface-card/u },
  {
    part: "ui-note",
    byHand:
      /"(?=[^"]*bg-gm-surface(?![\w-]))(?=[^"]*border-gm-border(?![\w-]))(?=[^"]*rounded)(?=[^"]*\sp-\d)/u,
  },
  { part: "ui-column", byHand: /max-w-6xl/u },
  {
    part: "ui-kicker",
    byHand: /"(?=[^"]*text-label)(?=[^"]*uppercase)(?=[^"]*tracking-)/u,
  },
];

const OFF_STEP =
  /(?<![\w.-])-?(?:p|px|py|pt|pb|pl|pr|mt|mb|my|mx|gap|gap-x|gap-y|space-y|space-x)-[23]\.5(?![\w.])|(?<![\w-])(?:p|px|py|m|mt|mb|gap)-\[\d/u;
const WIDTH_BY_HAND = /(?:min|max)-\[[\d.]+(?:px|r?em)\]:/u;

/** Its own spacing on purpose: a chip in a rounded pill. */
const OWN = new Set(["components/home/discover.tsx"]);

const root = join(import.meta.dirname, "..");
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
  .filter((file) => !OWN.has(file));

describe.each(PARTS)("$part", ({ byHand }) => {
  it("is used by name and never written out", () => {
    const copies = files.filter((file) =>
      byHand.test(readFileSync(join(root, file), "utf8"))
    );
    expect(copies).toEqual([]);
  });
});

/**
 * Space goes in steps of 8px, with 4px and 12px as half steps. 2px and 6px are
 * for the inside of a small part (an icon beside its label). 10px and 14px sit
 * on no step, so two parts that use them never line up (docs/design-system.md).
 */
it("keeps space on the steps", () => {
  expect(
    files.filter((file) =>
      OFF_STEP.test(readFileSync(join(root, file), "utf8"))
    )
  ).toEqual([]);
});

it("names a screen size and never writes its width", () => {
  expect(
    files.filter((file) =>
      WIDTH_BY_HAND.test(readFileSync(join(root, file), "utf8"))
    )
  ).toEqual([]);
});
