import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const MAIN_WRAP = /#main-content\s*\{\s*overflow-wrap:\s*anywhere;/u;
const TABLE_WRAP = /#main-content table\s*\{\s*overflow-wrap:\s*normal;/u;
const SELECT_WIDTH = /#main-content select\s*\{\s*max-inline-size:\s*100%;/u;
const TAB_BAR_CLEARANCE =
  /@media \(width < 48rem\)\s*\{\s*html:has\(\[data-slot="admin-tab-bar"\]\)\s*\{\s*scroll-padding-bottom:\s*calc\(5rem \+ env\(safe-area-inset-bottom\)\);/u;

describe("Ops content styles", () => {
  it("wraps long words in the content, preserves table sizing and caps selects", () => {
    expect(css).toMatch(MAIN_WRAP);
    expect(css).toMatch(TABLE_WRAP);
    expect(css).toMatch(SELECT_WIDTH);
  });

  it("reserves scroll space for the phone tab bar and safe area", () => {
    expect(css).toMatch(TAB_BAR_CLEARANCE);
  });
});
