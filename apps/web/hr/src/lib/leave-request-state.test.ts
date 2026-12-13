import { describe, expect, it } from "vitest";
import {
  checkLeaveDates,
  FORM_LEAVE_TYPES,
  isUuid,
  parseCoApprovers,
  parseDaysRequested,
} from "@/lib/leave-request-state";

const FIRST_AND_LAST_DAY_RE = /first and last day/u;
const REAL_RE = /real/u;

describe("checkLeaveDates", () => {
  it("accepts a range in order, including a single day", () => {
    expect(checkLeaveDates("2026-12-21", "2026-12-24")).toBeNull();
    expect(checkLeaveDates("2026-12-21", "2026-12-21")).toBeNull();
  });

  it("asks for both dates", () => {
    expect(checkLeaveDates("", "2026-12-24")).toMatch(FIRST_AND_LAST_DAY_RE);
    expect(checkLeaveDates("2026-12-21", "")).toMatch(FIRST_AND_LAST_DAY_RE);
  });

  it("refuses an end before the start", () => {
    expect(checkLeaveDates("2026-12-24", "2026-12-21")).toBe(
      "The last day must be on or after the first day."
    );
  });

  it("refuses dates that are not real calendar days", () => {
    expect(checkLeaveDates("2026-02-30", "2026-03-02")).toMatch(REAL_RE);
    expect(checkLeaveDates("21/12/2026", "2026-12-24")).toMatch(REAL_RE);
  });
});

describe("parseDaysRequested", () => {
  it("reads blank as null and whole or half days as numbers", () => {
    expect(parseDaysRequested("  ")).toBeNull();
    expect(parseDaysRequested("3")).toBe(3);
    expect(parseDaysRequested("0.5")).toBe(0.5);
  });

  it("refuses zero, negatives, quarters and text", () => {
    for (const value of ["0", "-1", "1.25", "two"]) {
      expect(parseDaysRequested(value)).toBe("invalid");
    }
  });
});

describe("FORM_LEAVE_TYPES", () => {
  it("leaves out professional appointment, which needs a sub-type", () => {
    expect(FORM_LEAVE_TYPES).not.toContain("PROFESSIONAL_APPOINTMENT");
    expect(FORM_LEAVE_TYPES).toContain("VACATION");
  });
});

describe("parseCoApprovers", () => {
  const SELF = "22222222-2222-4222-8222-222222222222";
  const ANN = "66666666-6666-4666-8666-666666666666";

  it("accepts none, and drops blanks and duplicates", () => {
    expect(parseCoApprovers([], SELF)).toEqual({ ok: true, userIds: [] });
    expect(parseCoApprovers([ANN, " ", ANN], SELF)).toEqual({
      ok: true,
      userIds: [ANN],
    });
  });

  it("refuses the person themselves, in any letter case", () => {
    expect(parseCoApprovers([SELF.toUpperCase()], SELF)).toMatchObject({
      ok: false,
    });
  });

  it("refuses anything that is not a user ID", () => {
    expect(parseCoApprovers(["../admin"], SELF)).toMatchObject({ ok: false });
    expect(isUuid(ANN)).toBe(true);
    expect(isUuid(`${ANN}x`)).toBe(false);
  });
});
