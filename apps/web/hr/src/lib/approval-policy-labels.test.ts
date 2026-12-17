import { describe, expect, it } from "vitest";
import { describePolicy } from "./approval-policy-labels";

const DEPARTMENTS = [{ id: "gaa-ops", name: "Operations" }];

describe("describePolicy", () => {
  it("names the department and the kind of request", () => {
    expect(describePolicy("hr:gaa-ops:LEAVE_REQUEST", DEPARTMENTS)).toEqual({
      department: "Operations",
      kind: "Leave requests",
    });
  });

  it("never shows a raw id for an unknown department or kind", () => {
    expect(describePolicy("hr:gone:SOMETHING_NEW", DEPARTMENTS)).toEqual({
      department: "Another department",
      kind: "Other requests",
    });
  });

  it("copes with a key that is not in the expected shape", () => {
    expect(describePolicy("odd", DEPARTMENTS)).toEqual({
      department: "Another department",
      kind: "Other requests",
    });
  });
});
