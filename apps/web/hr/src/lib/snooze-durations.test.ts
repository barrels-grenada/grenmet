import { describe, expect, it } from "vitest";
import { snoozeEnd } from "./snooze-durations";

const NOW = new Date("2026-12-17T12:00:00Z");

describe("snoozeEnd", () => {
  it("adds the listed length", () => {
    expect(snoozeEnd("24", NOW)?.toISOString()).toBe(
      "2026-12-18T12:00:00.000Z"
    );
  });

  it("refuses anything not on the list", () => {
    expect(snoozeEnd("", NOW)).toBeNull();
    expect(snoozeEnd("5", NOW)).toBeNull();
    expect(snoozeEnd("1e3", NOW)).toBeNull();
  });
});
