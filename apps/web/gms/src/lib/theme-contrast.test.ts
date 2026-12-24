import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every text pair of the GMS tokens stays readable (WCAG AA) in each theme. A
 * later theme that swaps the tokens joins THEMES and is held to the same list.
 */

const css = readFileSync(
  path.resolve(
    import.meta.dirname,
    "../../../../../packages/gms/src/styles/foundation.css"
  ),
  "utf8"
);

type Tokens = Record<string, string>;

const REFERENCE = /^var\(--gm-([a-z-]+)\)$/u;
const PLAIN_COLOUR = /^#[0-9a-f]{6}$/u;

function block(selector: string): Tokens {
  const start = css.indexOf(`\n  ${selector} {`);
  const body = css.slice(start, css.indexOf("\n  }", start));
  if (start < 0) {
    throw new Error(`no ${selector} block in foundation.css`);
  }
  return Object.fromEntries(
    [...body.matchAll(/--gm-([a-z-]+):\s*([^;]+);/gu)].map((match) => [
      match[1],
      (match[2] ?? "").trim(),
    ])
  );
}

const light = block(":root");
const THEMES: Record<string, Tokens> = {
  light,
  dark: { ...light, ...block(".gm-site.dark") },
};

type Rgb = readonly number[];

function colour(tokens: Tokens, name: string): Rgb {
  const value = tokens[name] ?? "";
  const reference = value.match(REFERENCE)?.[1];
  if (reference) {
    return colour(tokens, reference);
  }
  if (!PLAIN_COLOUR.test(value)) {
    throw new Error(`--gm-${name} is not a plain colour: ${value}`);
  }
  return [1, 3, 5].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
}

function luminance(rgb: Rgb): number {
  const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
    const v = channel / 255;
    return v <= 0.040_45 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgb, b: Rgb): number {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort(
    (x, y) => y - x
  );
  return (high + 0.05) / (low + 0.05);
}

const SURFACES = [
  "surface-page",
  "surface",
  "surface-panel",
  "surface-secondary",
  "surface-muted",
];
const INKS = [
  "text-primary",
  "text-secondary",
  "text-muted",
  "blue-ink",
  "sky-ink",
  "heading",
];
const DARK_GROUNDS = ["navy", "navy-raised", "navy-panel", "sky-deep"];

/** [text, ground, least ratio] */
const PAIRS: [string, string, number][] = [
  ...SURFACES.flatMap((ground) => [
    ...INKS.map((ink): [string, string, number] => [ink, ground, 4.5]),
    ["border-input", ground, 3] as [string, string, number],
  ]),
  ...DARK_GROUNDS.flatMap((ground): [string, string, number][] => [
    ["text-inverse", ground, 4.5],
    ["accent", ground, 4.5],
  ]),
  ["navy", "accent", 4.5],
  ["navy", "sky", 4.5],
  ["navy", "cloud", 4.5],
  ["text-inverse", "blue-ink-light", 4.5],
  // Bright blue carries large white text only.
  ["text-inverse", "blue", 3],
  ["text-inverse", "sky-mid", 4.5],
  ["text-inverse", "sky-light", 3],
  ...["green", "yellow", "amber", "red", "grey"].map(
    (level): [string, string, number] => [
      `warning-${level}-fg`,
      `warning-${level}-bg`,
      4.5,
    ]
  ),
];

describe.each(Object.keys(THEMES))("GMS %s theme contrast", (theme) => {
  const tokens: Tokens = {
    ...THEMES[theme],
    "blue-ink-light": light["blue-ink"] ?? "",
  };

  it.each(PAIRS)("%s on %s is at least %s:1", (ink, ground, least) => {
    expect(
      ratio(colour(tokens, ink), colour(tokens, ground))
    ).toBeGreaterThanOrEqual(least);
  });

  it("keeps small white text readable on the sky behind its scrim", () => {
    const scrim = (tokens.scrim ?? "").match(/[\d.]+/gu)?.map(Number) ?? [];
    const alpha = scrim[3] ?? 0;
    const under = colour(tokens, "sky-light");
    const mixed = under.map(
      (channel, at) => (scrim[at] ?? 0) * alpha + channel * (1 - alpha)
    );
    expect(ratio(colour(tokens, "text-inverse"), mixed)).toBeGreaterThanOrEqual(
      4.5
    );
  });

  it("leaves the official warning colours alone", () => {
    expect(
      ["green", "yellow", "amber", "red", "grey"].map(
        (level) => tokens[`risk-${level}`]
      )
    ).toEqual(["#00843d", "#ffe923", "#ff9900", "#cc0033", "#dcdcdc"]);
    expect(tokens.accent).not.toContain("orange");
  });
});
