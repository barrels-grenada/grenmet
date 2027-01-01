import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A "Late" badge was white on the dark red. A browser test only saw it while
// something was late, so the shared pair is checked here from the stylesheet.
const DARK =
  /^\.dark \{[^}]*\}/mu.exec(
    readFileSync(new URL("./globals.css", import.meta.url), "utf8")
  )?.[0] ?? "";

const value = (name: string) =>
  new RegExp(`--${name}: ([^;]+);`, "u").exec(DARK)?.[1] ?? "";

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.040_45
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe("dark destructive colours", () => {
  it("can be read on a filled badge", () => {
    // The text on the red is the page colour: a shared name, dark in dark mode.
    expect(value("destructive-foreground")).toBe("var(--background)");
    const [dark = 0, light = 0] = [
      luminance(value("destructive")),
      luminance(value("background")),
    ].sort((a, b) => a - b);
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
