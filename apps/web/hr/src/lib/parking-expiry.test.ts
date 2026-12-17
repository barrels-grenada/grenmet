import { describe, expect, it } from "vitest";
import { expiryState, grenadaToday } from "@/lib/parking-expiry";

describe("grenadaToday", () => {
  it("uses the Grenada calendar day, not UTC", () => {
    // 01:00 UTC on 2 Dec is still 1 Dec evening in Grenada (UTC-4).
    expect(grenadaToday(new Date("2026-12-02T01:00:00Z"))).toBe("2026-12-01");
  });
});

describe("expiryState", () => {
  const today = "2026-12-17";
  it("is undated without a date", () => {
    expect(expiryState(null, today)).toBe("undated");
    expect(expiryState(undefined, today)).toBe("undated");
  });
  it("is expired the day after, and current to the day itself", () => {
    expect(expiryState("2026-12-16", today)).toBe("expired");
    expect(expiryState("2026-12-17", today)).toBe("soon");
  });
  it("is soon within 30 days and current beyond", () => {
    expect(expiryState("2027-01-16", today)).toBe("soon");
    expect(expiryState("2027-01-17", today)).toBe("current");
  });
});
