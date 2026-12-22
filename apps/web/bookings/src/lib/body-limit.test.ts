import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("Bookings request body cap", () => {
  it("is what the Worker entry applies", () => {
    const entry = readFileSync(
      join(process.cwd(), "body-limit-worker.mjs"),
      "utf8"
    );
    expect(entry).toContain("BOOKINGS_BODY_LIMIT_BYTES");
    expect(entry).toContain("withRequestBodyLimit");
    const config = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8");
    expect(config).toContain('"main": "body-limit-worker.mjs"');
  });
});
