import { describe, expect, it } from "vitest";
import {
  ABSENTEE_REASON_LABELS,
  ABSENTEE_REASONS,
  checkAbsenteeFields,
} from "@/lib/absentee-report-state";

const OK = { endTime: "", reportDate: "2026-12-15", startTime: "" };

describe("checkAbsenteeFields", () => {
  it("accepts a date alone, or with ordered times", () => {
    expect(checkAbsenteeFields(OK)).toBeNull();
    expect(
      checkAbsenteeFields({ ...OK, startTime: "08:00", endTime: "16:30" })
    ).toBeNull();
  });

  it("refuses a missing or impossible date", () => {
    for (const reportDate of ["", "2026-02-30", "15/12/2026"]) {
      expect(checkAbsenteeFields({ ...OK, reportDate })).toBe(
        "Enter the day of the absence as a real calendar day."
      );
    }
  });

  it("refuses malformed or reversed times", () => {
    expect(checkAbsenteeFields({ ...OK, startTime: "8am" })).toBe(
      "Enter times as hours and minutes, for example 08:30."
    );
    expect(
      checkAbsenteeFields({ ...OK, startTime: "16:00", endTime: "08:00" })
    ).toBe("The end time must be after the start time.");
  });

  it("has a label for every reason the API knows", () => {
    for (const reason of ABSENTEE_REASONS) {
      expect(ABSENTEE_REASON_LABELS[reason]).toBeTruthy();
    }
  });
});
