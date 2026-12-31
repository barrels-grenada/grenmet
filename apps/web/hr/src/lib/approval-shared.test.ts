import { describe, expect, it } from "vitest";
import { offersDecision } from "@/lib/approval-shared";

const NONE = new Set<string>();
const step = (entity_type: string, more: object = {}) => ({
  entity_type,
  is_required: true,
  purpose: "APPROVAL",
  step_is_named: false,
  ...more,
});

describe("offersDecision", () => {
  it("asks for the hours keys on a time sheet, each for its own button", () => {
    const sheet = step("timesheet");
    for (const decision of ["APPROVE", "REJECT", "RETURN"] as const) {
      expect(offersDecision(sheet, decision, NONE)).toBe(false);
    }
    const reject = new Set(["timesheet.review.reject"]);
    expect(offersDecision(sheet, "REJECT", reject)).toBe(true);
    expect(offersDecision(sheet, "RETURN", reject)).toBe(false);
    expect(
      offersDecision(sheet, "APPROVE", new Set(["timesheet.approve"]))
    ).toBe(true);
  });

  it("lets attendance be approved without a key, but not declined", () => {
    for (const kind of ["attendance", "attendance_correction"]) {
      expect(offersDecision(step(kind), "APPROVE", NONE)).toBe(true);
      expect(offersDecision(step(kind), "RETURN", NONE)).toBe(false);
    }
  });

  it("asks no key of a person named on the step, nor for other kinds", () => {
    const named = step("timesheet", { step_is_named: true });
    expect(offersDecision(named, "RETURN", NONE)).toBe(true);
    expect(offersDecision(step("shift_swap"), "REJECT", NONE)).toBe(true);
  });

  it("only marks a recording step as done", () => {
    const recording = step("timesheet", { purpose: "RECORDING" });
    expect(offersDecision(recording, "APPROVE", NONE)).toBe(true);
    expect(offersDecision(recording, "REJECT", NONE)).toBe(false);
  });
});
