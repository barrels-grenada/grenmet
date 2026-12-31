import { describe, expect, it } from "vitest";
import { labelLink, qrMatrix } from "./qr";

const SIGNED = "/a/v1.GND-A0010.c2lnbmF0dXJl";

describe("labelLink", () => {
  it("puts the signed path behind the app's address", () => {
    expect(labelLink(SIGNED, "https://janitor.example.com/")).toBe(
      `https://janitor.example.com${SIGNED}`
    );
  });

  it("keeps the signed path, never the bare code, without an address", () => {
    expect(labelLink(SIGNED)).toBe(SIGNED);
  });
});

describe("qrMatrix", () => {
  it("draws a square symbol with finder patterns", () => {
    const { path, size } = qrMatrix("GND-A0010");
    // Version 1 (21×21) is enough for a short area code.
    expect(size).toBe(21);
    // Top-left finder pattern corner module is always dark.
    expect(path.startsWith("M0 0h1v1h-1z")).toBe(true);
  });
});
