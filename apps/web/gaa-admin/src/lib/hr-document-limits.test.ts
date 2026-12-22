// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HR_DOCUMENT_PROXY_BODY_LIMIT_BYTES,
  HR_DOCUMENT_TOO_LARGE_MESSAGE,
  hrDocumentSizeProblem,
  MAX_HR_DOCUMENT_BYTES,
  MAX_HR_DOCUMENT_LABEL,
} from "@/lib/hr-document-limits";
import nextConfig from "../../next.config";

const MIB = 1024 * 1024;
const NEXT_DEFAULT_PROXY_BODY_BYTES = 10 * MIB;
const API_LIMIT_PATTERN = /^MAX_DOCUMENT_BYTES = (\d+) \* 1024 \* 1024$/mu;

describe("HR document limits (#2351)", () => {
  it("matches the limit the API enforces", () => {
    const service = path.resolve(
      import.meta.dirname,
      "../../../../api/fastapi/src/hr/documents/service.py"
    );
    const match = API_LIMIT_PATTERN.exec(readFileSync(service, "utf8"));
    expect(match?.[1]).toBeDefined();
    expect(MAX_HR_DOCUMENT_BYTES).toBe(Number(match?.[1]) * MIB);
  });

  it("copies more than the largest document, and more than Next's 10 MB default", () => {
    expect(HR_DOCUMENT_PROXY_BODY_LIMIT_BYTES).toBeGreaterThan(
      MAX_HR_DOCUMENT_BYTES
    );
    expect(HR_DOCUMENT_PROXY_BODY_LIMIT_BYTES).toBeGreaterThan(
      NEXT_DEFAULT_PROXY_BODY_BYTES
    );
  });

  it("is the limit Next applies to the proxy's request-body copy", async () => {
    const config = await nextConfig;
    expect(config.experimental?.proxyClientMaxBodySize).toBe(
      HR_DOCUMENT_PROXY_BODY_LIMIT_BYTES
    );
  });

  it("accepts a file just under and exactly at the limit", () => {
    expect(hrDocumentSizeProblem(MAX_HR_DOCUMENT_BYTES - 1)).toBeNull();
    expect(hrDocumentSizeProblem(MAX_HR_DOCUMENT_BYTES)).toBeNull();
  });

  it("refuses a file just over the limit, saying what the limit is", () => {
    expect(hrDocumentSizeProblem(MAX_HR_DOCUMENT_BYTES + 1)).toBe(
      HR_DOCUMENT_TOO_LARGE_MESSAGE
    );
    expect(HR_DOCUMENT_TOO_LARGE_MESSAGE).toContain(MAX_HR_DOCUMENT_LABEL);
    expect(HR_DOCUMENT_TOO_LARGE_MESSAGE).toContain("25 MB");
  });

  it("refuses a file far over the limit and an empty file", () => {
    expect(hrDocumentSizeProblem(500 * MIB)).toBe(
      HR_DOCUMENT_TOO_LARGE_MESSAGE
    );
    expect(hrDocumentSizeProblem(0)).toBe("Choose a file that is not empty.");
  });
});
