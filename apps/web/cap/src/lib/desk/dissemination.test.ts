import { describe, expect, it } from "vitest";
import {
  grenadaInputNow,
  grenadaInputToIso,
  isClosedAlert,
} from "./dissemination";

describe("grenadaInputToIso", () => {
  it("reads a typed Grenada time as UTC-4 and returns the UTC instant", () => {
    expect(grenadaInputToIso("2026-12-21T14:30")).toBe(
      "2026-12-21T18:30:00.000Z"
    );
  });

  it("uses UTC-4 in summer too, because Grenada has no daylight saving", () => {
    expect(grenadaInputToIso("2026-07-01T09:00")).toBe(
      "2026-07-01T13:00:00.000Z"
    );
  });

  it("moves an evening time into the next UTC day", () => {
    expect(grenadaInputToIso("2026-12-21T23:30")).toBe(
      "2026-12-22T03:30:00.000Z"
    );
  });

  it("returns null for empty, malformed or impossible input", () => {
    for (const value of [
      "",
      "   ",
      "2026-12-21",
      "21/12/2026 14:30",
      "2026-12-21T25:00",
      "2026-02-31T10:00",
    ]) {
      expect(grenadaInputToIso(value)).toBeNull();
    }
  });
});

describe("grenadaInputNow", () => {
  it("shows a UTC instant as the Grenada input value", () => {
    expect(grenadaInputNow(new Date("2026-12-21T18:30:00Z"))).toBe(
      "2026-12-21T14:30"
    );
  });

  it("rolls back across midnight into the previous Grenada day", () => {
    expect(grenadaInputNow(new Date("2026-12-22T02:15:00Z"))).toBe(
      "2026-12-21T22:15"
    );
  });

  it("round-trips with grenadaInputToIso to the minute", () => {
    const now = new Date("2026-12-21T18:30:00Z");
    expect(grenadaInputToIso(grenadaInputNow(now))).toBe(
      "2026-12-21T18:30:00.000Z"
    );
  });
});

describe("isClosedAlert", () => {
  it("is true for an expired and for a cancelled warning, the two states that take a post-event review", () => {
    expect(isClosedAlert("EXPIRED")).toBe(true);
    expect(isClosedAlert("CANCELLED")).toBe(true);
  });

  it("is false for a draft, a submitted, an approved and a published warning, which are not closed", () => {
    for (const state of [
      "DRAFT",
      "SUBMITTED",
      "APPROVED",
      "PUBLISHED",
    ] as const) {
      expect(isClosedAlert(state)).toBe(false);
    }
  });
});
