// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { baselineSecurityHeaders } from "@barrelsgd/ui/lib/security-headers";
import { describe, expect, it } from "vitest";

// Workers Static Assets serve .open-next/assets before the Worker runs, so
// next.config headers() never reach /_next/static/* or public/*; this file does.
describe("public/_headers", () => {
  it("carries exactly the baseline security headers on /* (#3366, #3370)", () => {
    const file = path.resolve(import.meta.dirname, "../public/_headers");
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    expect(lines[0]).toBe("/*");
    const parsed = lines.slice(1).map((l) => {
      const i = l.indexOf(":");
      return { key: l.slice(0, i).trim(), value: l.slice(i + 1).trim() };
    });
    expect(parsed).toEqual(baselineSecurityHeaders());
  });
});

describe("next.config headers()", () => {
  it("sends the baseline security headers on every page (#3370)", async () => {
    const { default: config } = await import("../next.config");
    const rules = await config.headers?.();
    const all = rules?.find((rule) => rule.source === "/:path*");
    expect(all?.headers).toEqual(
      expect.arrayContaining(baselineSecurityHeaders())
    );
  });
});
