import { describe, expect, it } from "vitest";
import { checkShiftExchangeFields, isIsoDate } from "./shift-exchange-state";

const BOTH_DAYS_RE = /both duty days/u;
const REAL_DAYS_RE = /real calendar days/u;
const BEFORE_RE = /cannot be before/u;

const OK = {
  effectiveDate: "",
  restorationDate: "",
  sourceDate: "2026-12-20",
  targetDate: "2026-12-22",
};

describe("shift exchange fields", () => {
  it("accepts real days and a restoration on or after the effective day", () => {
    expect(checkShiftExchangeFields(OK)).toBeNull();
    expect(
      checkShiftExchangeFields({
        ...OK,
        effectiveDate: "2026-12-20",
        restorationDate: "2026-12-20",
      })
    ).toBeNull();
  });

  it("refuses unreal days and a restoration before the effective day", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(checkShiftExchangeFields({ ...OK, sourceDate: "" })).toMatch(
      BOTH_DAYS_RE
    );
    expect(
      checkShiftExchangeFields({ ...OK, targetDate: "2026-02-30" })
    ).toMatch(BOTH_DAYS_RE);
    expect(checkShiftExchangeFields({ ...OK, effectiveDate: "soon" })).toMatch(
      REAL_DAYS_RE
    );
    expect(
      checkShiftExchangeFields({
        ...OK,
        effectiveDate: "2026-12-25",
        restorationDate: "2026-12-24",
      })
    ).toMatch(BEFORE_RE);
  });
});
