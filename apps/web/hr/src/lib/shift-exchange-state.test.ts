import { describe, expect, it } from "vitest";
import { checkShiftExchangeFields, isIsoDate } from "./shift-exchange-state";

const BOTH_DAYS_RE = /both duty days/u;
const OK = { sourceDate: "2026-12-20", targetDate: "2026-12-22" };

describe("shift exchange fields", () => {
  it("accepts two real days", () => {
    expect(checkShiftExchangeFields(OK)).toBeNull();
  });

  it("refuses a blank or unreal day", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(checkShiftExchangeFields({ ...OK, sourceDate: "" })).toMatch(
      BOTH_DAYS_RE
    );
    expect(
      checkShiftExchangeFields({ ...OK, targetDate: "2026-02-30" })
    ).toMatch(BOTH_DAYS_RE);
  });
});
