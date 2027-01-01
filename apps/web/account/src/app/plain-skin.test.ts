import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The account app's "Plain" skin (owner decision 3 Dec 2026): the brand values
// from the shared stylesheet, account-scoped, checked for WCAG AA.
const css = readFileSync(
  path.resolve(import.meta.dirname, "./globals.css"),
  "utf8"
);

const shared = readFileSync(
  new URL(import.meta.resolve("@barrelsgd/ui/styles/barrels")),
  "utf8"
);

const HEX = /^#[0-9a-f]{6}$/u;
const TOKEN = /(--[a-z-]+):\s*([^;]+);/gu;
const REFERENCE = /^var\((--[a-z-]+)\)$/u;

function block(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {\n`);
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("}", start));
}

function tokens(isDark: boolean): Record<string, string | undefined> {
  const rules = [block(shared, ":root"), block(css, ":root")];
  if (isDark) {
    rules.push(block(shared, ":root.barrels-theme.dark"), block(css, ".dark"));
  }
  const values = new Map<string, string>();
  for (const [, name, value] of rules.join("\n").matchAll(TOKEN)) {
    if (name !== undefined && value !== undefined) {
      values.set(name, value);
    }
  }
  function resolve(name: string): string | undefined {
    const value = values.get(name);
    const reference = value?.match(REFERENCE)?.[1];
    return reference ? resolve(reference) : value;
  }

  return Object.fromEntries(
    Array.from(values.keys())
      .filter((name) => name.startsWith("--account-"))
      .map((name) => [name.slice("--account-".length), resolve(name)])
  );
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string | undefined): number {
  if (hex === undefined || !HEX.test(hex)) {
    throw new Error(`not a colour token: ${hex}`);
  }
  const part = (i: number) => channel(Number.parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
}

function contrast(a: string | undefined, b: string | undefined): number {
  const one = luminance(a);
  const two = luminance(b);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

const light = tokens(false);
const dark = tokens(true);

describe("Plain skin cascade", () => {
  // The skin must win over the shared @barrelsgd/ui globals and their .dark,
  // so its blocks have to come later in the file than every @import.
  const rootAt = css.indexOf(":root {");
  const darkAt = css.indexOf(".dark {");

  it("places the skin :root block after every shared @import", () => {
    expect(rootAt).toBeGreaterThan(-1);
    const imports = [...css.matchAll(/^@import\s.*;$/gmu)];
    expect(imports.length).toBeGreaterThanOrEqual(3);
    for (const match of imports) {
      expect(match.index).toBeLessThan(rootAt);
    }
  });

  it("places .dark after :root so dark values win", () => {
    expect(darkAt).toBeGreaterThan(rootAt);
  });
});

describe("Plain skin tokens", () => {
  it("maps the semantic layer onto the account tokens", () => {
    for (const mapping of [
      "--background: var(--account-ground)",
      "--foreground: var(--account-ink)",
      "--primary: var(--account-blue)",
      "--muted-foreground: var(--account-muted)",
      "--ring: var(--account-blue)",
      "--warning: var(--account-warning)",
      "--brand-font-sans: var(--account-font-sans)",
    ]) {
      expect(css).toContain(mapping);
    }
    expect(css).toContain("--font-manrope");
  });

  for (const [mode, t] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    it(`meets WCAG AA in ${mode}`, () => {
      // Text: 4.5:1.
      for (const ground of [t.ground, t.mist]) {
        expect(contrast(t.ink, ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.muted, ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.link, ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.negative, ground)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(t["on-blue"], t.blue)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t["on-status"], t.negative)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.positive, t.ground)).toBeGreaterThanOrEqual(4.5);
      // Focus ring, field borders and the filled primary: 3:1 (non-text).
      expect(contrast(t.blue, t.ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(t["field-line"], t.ground)).toBeGreaterThanOrEqual(3);
      // Warning meter and warning tiles (non-text, WCAG 1.4.11), on both
      // grounds the meter and tiles sit on.
      for (const ground of [t.ground, t.mist]) {
        expect(contrast(t.warning, ground)).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
