import { describe, expect, it } from "vitest";
import { writeFailureMessage } from "@/lib/hr-setup-write";

describe("writeFailureMessage", () => {
  it("passes on the API's own sentence", () => {
    expect(
      writeFailureMessage(
        { ok: false, reason: "refused", message: "Grade code already exists" },
        "grade"
      )
    ).toBe("Grade code already exists");
  });
  it("names the thing for the other failures", () => {
    expect(
      writeFailureMessage({ ok: false, reason: "invalid" }, "grade")
    ).toContain("Check the grade");
    expect(
      writeFailureMessage({ ok: false, reason: "unavailable" }, "holiday")
    ).toContain("could not save this holiday");
  });
});
