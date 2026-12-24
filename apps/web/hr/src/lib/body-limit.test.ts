import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bodyLimitFor,
  HR_BODY_LIMIT_BYTES,
  READ_SIGN_BODY_LIMIT_BYTES,
  READ_SIGN_FILE_LIMIT_BYTES,
} from "./body-limit";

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
    expect(entry).toContain("bodyLimitFor(new URL(request.url).pathname)");
    const config = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8");
    expect(config).toContain('"main": "body-limit-worker.mjs"');
  });

  it("is larger only where a read-and-sign document is uploaded", () => {
    const id = "44444444-4444-4444-8444-444444444444";
    for (const path of ["/gaa/read-and-sign/new", `/gaa/read-and-sign/${id}`]) {
      expect(bodyLimitFor(path)).toBe(READ_SIGN_BODY_LIMIT_BYTES);
    }
    for (const path of [
      "/gaa/read-and-sign",
      "/gaa/me/read-and-sign",
      "/gaa/setup",
      "/read-and-sign/new",
    ]) {
      expect(bodyLimitFor(path)).toBe(HR_BODY_LIMIT_BYTES);
    }
    expect(READ_SIGN_FILE_LIMIT_BYTES).toBeLessThan(READ_SIGN_BODY_LIMIT_BYTES);
  });

  it("is the limit Next.js applies to server actions", () => {
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    const megabytes = READ_SIGN_BODY_LIMIT_BYTES / 1024 / 1024;
    expect(config).toContain(`bodySizeLimit: "${megabytes}mb"`);
  });
});
