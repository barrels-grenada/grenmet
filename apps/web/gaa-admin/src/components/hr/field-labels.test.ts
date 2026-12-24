import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ABSENCE_LABELS,
  DAILY_STATUS_LABELS,
  DEVICE_LABELS,
  GRADE_LABELS,
  LEAVE_BALANCE_LABELS,
  LEAVE_LABELS,
  NEW_GRADE_LABELS,
  NEW_STAFF_LABELS,
  PARKING_LABELS,
  PAY_LINE_LABELS,
  SHIFT_EXCHANGE_LABELS,
  STAFF_LABELS,
} from "./field-labels";

/** A label that is changed on a form must change here too. */
describe("the names in a refusal are the names on the form", () => {
  it.each([
    ["absentee/absentee-editor.tsx", ABSENCE_LABELS],
    ["leave/leave-application-editor.tsx", LEAVE_LABELS],
    ["parking/parking-application.tsx", PARKING_LABELS],
    ["payroll/manual-line-form.tsx", PAY_LINE_LABELS],
    ["setup/add-staff-form.tsx", NEW_STAFF_LABELS],
    ["setup/create-grade.tsx", NEW_GRADE_LABELS],
    ["setup/staff-setup.tsx", GRADE_LABELS],
    ["setup/staff-setup.tsx", STAFF_LABELS],
    ["setup/staff-setup.tsx", LEAVE_BALANCE_LABELS],
    ["shift/shift-exchange-editor.tsx", SHIFT_EXCHANGE_LABELS],
    ["status/daily-status-editor.tsx", DAILY_STATUS_LABELS],
    ["terminal/terminal-users.tsx", DEVICE_LABELS],
  ])("in %s", (file, labels) => {
    const form = readFileSync(
      join(process.cwd(), "src/components/hr", file),
      "utf8"
    );
    // Parking shows the approver list without a heading of its own.
    const missing = Object.values(labels).filter(
      (label) =>
        !(
          (label === "Co-approvers" && form.includes("<CoApproverPicker")) ||
          form.toLowerCase().includes(label.toLowerCase())
        )
    );
    expect(missing).toEqual([]);
  });
});
