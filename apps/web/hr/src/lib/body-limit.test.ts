import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HR_BODY_LIMIT_BYTES } from "./body-limit";

const API_LIMIT = /^MAX_IMPORT_BYTES = (\d+) \* (\d+)$/mu;

describe("HR request body cap", () => {
  it("is not below the API's CSV import limit", () => {
    // The API source lives outside the app (vitest runs from the app folder).
    const source = readFileSync(
      join(
        process.cwd(),
        "../../api/fastapi/src/hr/attendance/terminal_service.py"
      ),
      "utf8"
    );
    const match = API_LIMIT.exec(source);
    expect(match).not.toBeNull();
    const apiBytes = Number(match?.[1]) * Number(match?.[2]);
    expect(HR_BODY_LIMIT_BYTES).toBeGreaterThanOrEqual(apiBytes);
  });

  it("is what the Worker entry applies", () => {
    const entry = readFileSync(
      join(process.cwd(), "body-limit-worker.mjs"),
      "utf8"
    );
    expect(entry).toContain("HR_BODY_LIMIT_BYTES");
    const config = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8");
    expect(config).toContain('"main": "body-limit-worker.mjs"');
  });
});
