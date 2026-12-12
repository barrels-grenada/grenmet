import { describe, expect, it } from "vitest";
import { labelToken } from "@/lib/label";

describe("labelToken", () => {
  it("reads the token from a label link", () => {
    expect(labelToken("https://janitor.example.test/a/abc.def-1")).toBe(
      "abc.def-1"
    );
    expect(labelToken("/a/abc123/")).toBe("abc123");
    expect(labelToken("https://x.example.test/a/tok?x=1#y")).toBe("tok");
  });

  it("accepts a bare token", () => {
    expect(labelToken("  abc.def-1 ")).toBe("abc.def-1");
  });

  it("refuses text that is not a label", () => {
    expect(labelToken("")).toBeNull();
    expect(labelToken("hello world")).toBeNull();
    expect(labelToken("https://example.test/other")).toBeNull();
    expect(labelToken("a".repeat(101))).toBeNull();
  });
});
