import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Every text and background pair the site uses, in both themes (WCAG 1.4.3).
const css = readFileSync(new URL("globals.css", import.meta.url), "utf8");
const [lightCss = "", darkCss = ""] = css.split("\n.dark {");
const TOKEN = /--gaa-([a-z-]+): (#[0-9a-f]{6});/gu;

const tokens = (source: string) =>
  Object.fromEntries(
    [...source.matchAll(TOKEN)].map(([, name, hex]) => [name, hex])
  ) as Record<string, string>;

const light = tokens(lightCss);
const dark = { ...light, ...tokens(darkCss) };

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort(
    (x, y) => y - x
  );
  return (high + 0.05) / (low + 0.05);
}

const PAIRS = [
  ["ink", "paper"],
  ["ink", "mist"],
  ["navy", "paper"],
  ["navy", "mist"],
  ["muted", "paper"],
  ["muted", "mist"],
  // Links in running text sit on paper only: on mist they use navy.
  ["sea", "paper"],
  // The primary button and the airport signs.
  ["paper", "navy"],
  ["gold", "navy-ink"],
] as const;

describe.each([
  ["light", light],
  ["dark", dark],
])("%s theme", (_name, theme) => {
  it.each(PAIRS)("reads %s on %s", (text, background) => {
    expect(
      contrast(theme[text] ?? "", theme[background] ?? "")
    ).toBeGreaterThanOrEqual(4.5);
  });
});
