import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// A "Late" badge was white on the dark red. A browser test only saw it while
// something was late, so the pair is checked here from each stylesheet.
const repo = new URL("../../", import.meta.url);
// A dark palette is a `.dark` block, or `:root` for a site that follows the
// device. Both give the page colour as a value; the light blocks use names.
const palette = /^[ \t]*(?:\.dark|:root) \{[^}]*\}/gmu;
const darkPage = /--background: #/u;
const sixDigitHex = /^#[\da-f]{6}$/iu;

// Each stylesheet and how many dark palettes it holds.
const stylesheets = [
  ["packages/ui/src/styles/globals.css", 1],
  ["apps/web/gaa-admin/src/app/globals.css", 1],
  ["apps/web/gms/src/app/globals.css", 1],
  ["apps/web/docs/src/styles/tailwind.css", 2],
  ["apps/web/auth/src/app/globals.css", 1],
];

function luminance(hex) {
  assert.match(hex, sixDigitHex);
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.040_45
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const [path, expected] of stylesheets) {
  test(`${path}: text on the dark destructive red can be read`, () => {
    const css = readFileSync(new URL(path, repo), "utf8");
    const blocks = (css.match(palette) ?? []).filter(
      (block) => darkPage.test(block) && block.includes("--destructive:")
    );
    assert.equal(blocks.length, expected);
    for (const block of blocks) {
      const value = (name) =>
        new RegExp(`--${name}: ([^;]+);`, "u").exec(block)?.[1] ?? "";
      // The text on the red is the page colour, dark in dark mode.
      assert.equal(value("destructive-foreground"), "var(--background)");
      const [dark, light] = [
        luminance(value("destructive")),
        luminance(value("background")),
      ].sort((a, b) => a - b);
      assert.ok((light + 0.05) / (dark + 0.05) >= 4.5);
    }
  });
}
