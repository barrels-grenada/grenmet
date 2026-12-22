import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GAA_ADMIN_BODY_LIMIT_BYTES } from "./body-limit";

// The app folder, found from this file so the cwd does not matter.
const APP_DIR = resolve(import.meta.dirname, "../..");
const API_LIMIT = /^MAX_DOCUMENT_BYTES = (\d+) \* (\d+) \* (\d+)$/mu;
const PROXY_LIMIT = /^const MAX_REQUEST_BYTES = (\d+) \* (\d+) \* (\d+);$/mu;

function bytes(match: RegExpExecArray | null): number {
  expect(match).not.toBeNull();
  return Number(match?.[1]) * Number(match?.[2]) * Number(match?.[3]);
}

describe("GAA Admin request body cap", () => {
  it("is above the API's HR document limit", () => {
    // The API source lives outside the app (vitest runs from the app folder).
    const source = readFileSync(
      join(APP_DIR, "../../api/fastapi/src/hr/documents/service.py"),
      "utf8"
    );
    expect(GAA_ADMIN_BODY_LIMIT_BYTES).toBeGreaterThan(
      bytes(API_LIMIT.exec(source))
    );
  });

  it("equals the proxy route's own limit", () => {
    const source = readFileSync(
      join(APP_DIR, "src/app/api/[...path]/route.ts"),
      "utf8"
    );
    expect(GAA_ADMIN_BODY_LIMIT_BYTES).toBe(bytes(PROXY_LIMIT.exec(source)));
  });

  it("is what the Worker entry applies", () => {
    const entry = readFileSync(join(APP_DIR, "body-limit-worker.mjs"), "utf8");
    expect(entry).toContain("GAA_ADMIN_BODY_LIMIT_BYTES");
    const config = readFileSync(join(APP_DIR, "wrangler.jsonc"), "utf8");
    expect(config).toContain('"main": "body-limit-worker.mjs"');
  });
});
