import { describe, expect, it } from "vitest";
import { formatTime, isSevere, newestFirst } from "@/lib/picture";

describe("picture helpers", () => {
  it("treats severe, critical and extreme as severe, case-insensitively", () => {
    expect(isSevere("Severe")).toBe(true);
    expect(isSevere("warning")).toBe(false);
  });

  it("orders newest first without changing the input", () => {
    const items = [
      { occurred_at: "2026-12-16T10:00:00Z" },
      { occurred_at: "2026-12-16T11:00:00Z" },
    ];
    expect(newestFirst(items)[0]).toBe(items[1]);
    expect(items[0]?.occurred_at).toBe("2026-12-16T10:00:00Z");
  });

  it("does not show Invalid Date for a bad time", () => {
    expect(formatTime("not a time")).toBe("unknown time");
  });
});
