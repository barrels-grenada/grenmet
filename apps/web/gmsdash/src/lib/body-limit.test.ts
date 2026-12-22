import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("GMS Dashboard request body cap", () => {
  it("is what the Worker entry applies", () => {
    const entry = readFileSync(
      join(process.cwd(), "staging-worker.mjs"),
      "utf8"
    );
    expect(entry).toContain("GMSDASH_BODY_LIMIT_BYTES");
    expect(entry).toContain("withRequestBodyLimit");
    const config = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8");
    expect(config).toContain('"main": "staging-worker.mjs"');
  });

  it("is what the production entry applies", () => {
    const entry = readFileSync(
      join(process.cwd(), "body-limit-worker.mjs"),
      "utf8"
    );
    expect(entry).toContain("GMSDASH_BODY_LIMIT_BYTES");
    expect(entry).toContain("withRequestBodyLimit");
  });
});
