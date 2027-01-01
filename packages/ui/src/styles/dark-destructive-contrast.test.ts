import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The dark palette is copied into several apps. A "Late" badge is white text on
// the red when the foreground is wrong, which a browser test only sees while
// something is late, so the pair is checked here from the stylesheets.
const SHEETS = [
  "./globals.css",
  "../../../../apps/web/gaa-admin/src/app/globals.css",
  "../../../../apps/web/gms/src/app/globals.css",
  "../../../../apps/web/docs/src/styles/tailwind.css",
];
const PAIR =
  /--destructive: (#[\da-f]{6});\s*--destructive-foreground: (#[\da-f]{6});/gu;

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.040_45
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (one: string, other: string) => {
  const [dark = 0, light = 0] = [luminance(one), luminance(other)].sort(
    (a, b) => a - b
  );
  return (light + 0.05) / (dark + 0.05);
};

describe("dark destructive colours", () => {
  it.each(SHEETS)("can be read on a filled badge: %s", (sheet) => {
    const pairs = [
      ...readFileSync(new URL(sheet, import.meta.url), "utf8").matchAll(PAIR),
    ];
    expect(pairs.length).toBeGreaterThan(0);
    for (const [, fill = "", text = ""] of pairs) {
      expect(contrast(fill, text)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
