import type { StaffRecord } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { employmentNotActive, getStaffStatus } from "./staff-status";

const TODAY = "2026-12-28";
const COMPLETE: StaffRecord = {
  user_id: "invented-staff",
  name: "Ada Example",
  email: "ada@example.com",
  number: "S-100",
  department_id: "operations",
  grade_id: "officer",
  account_active: true,
  email_verified: true,
  registration_pending: false,
  mailbox_ready: false,
  employment_ready: true,
  employee_number: "E-100",
  employment_type: "FULL_TIME",
  start_date: "2024-06-03",
  status: "ready",
};

describe("staff status", () => {
  it("takes the first applicable task in order", () => {
    let member: StaffRecord = {
      ...COMPLETE,
      status: "draft",
      employment_ready: false,
      registration_pending: true,
      account_active: false,
      email_verified: false,
      employee_number: null,
      employment_type: null,
      start_date: null,
      department_id: "",
      grade_id: "",
      probation_end_date: "2027-01-04",
    };

    const order: [string, Partial<StaffRecord>][] = [
      ["Staff access awaiting approval", { registration_pending: false }],
      ["Account disabled", { account_active: true }],
      ["Email not confirmed", { email_verified: true }],
      ["No employee number set", { employee_number: COMPLETE.employee_number }],
      ["No employment type set", { employment_type: COMPLETE.employment_type }],
      [
        "No start date set",
        {
          start_date: COMPLETE.start_date,
          status: "ready",
          employment_ready: true,
        },
      ],
      ["No department set", { department_id: COMPLETE.department_id }],
      ["No grade set", { grade_id: COMPLETE.grade_id }],
      ["Probation ends 4 Jan", { probation_completed_date: "2026-12-28" }],
    ];

    for (const [label, fix] of order) {
      expect(getStaffStatus(member, TODAY)).toMatchObject({
        kind: "attention",
        label,
      });
      member = { ...member, ...fix };
    }
    expect(getStaffStatus(member, TODAY)).toBeNull();
  });

  it.each([
    [{ status: "draft", employment_ready: false }, "Employment not active"],
    [
      { employment_status: "TERMINATED", employee_number: null },
      "Employment not active",
    ],
    [
      { status: "inactive", employment_status: "ACTIVE" },
      "Staff credential withdrawn",
    ],
    [{ status: "new-api-state" }, "Status not recognised"],
  ] as const)("shows a state ahead of tasks", (changes, label) => {
    expect(
      getStaffStatus({ ...COMPLETE, email_verified: false, ...changes }, TODAY)
    ).toMatchObject({ kind: "state", label });
  });

  it.each([
    ["2026-12-27", "Probation ended 27 Dec"],
    ["2026-12-28", "Probation ends 28 Dec"],
    ["2027-01-27", "Probation ends 27 Jan"],
    ["2027-01-28", undefined],
    ["invalid", undefined],
  ])("checks the 30-day window for probation ending %s", (date, label) => {
    expect(
      getStaffStatus({ ...COMPLETE, probation_end_date: date }, TODAY)?.label
    ).toBe(label);
  });
});

describe("employment that is over", () => {
  it.each([
    ["an ended employment", { employment_status: "TERMINATED" }, true],
    ["a complete record that is a draft again", { status: "draft" }, true],
    [
      "a new record that is not complete",
      { start_date: null, status: "draft" },
      false,
    ],
    ["somebody at work", {}, false],
  ])("tells %s", (_name, change, over) => {
    expect(employmentNotActive({ ...COMPLETE, ...change } as never)).toBe(over);
  });
});
