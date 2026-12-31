import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const social = new URL(
  "../../apps/api/fastapi/src/rewards_social/",
  import.meta.url
);
const rawName =
  /\.full_name\b|(?:\{|return |": )\s*(?:\w+\.)?(?:first|last)_name\b/gu;

test("rewards social never formats raw account names directly", () => {
  for (const file of readdirSync(social)) {
    if (!file.endsWith(".py")) {
      continue;
    }
    const source = readFileSync(new URL(file, social), "utf8");
    assert.equal(
      source.match(rawName),
      null,
      `Use auth.shown_names in ${file}`
    );
  }
});
