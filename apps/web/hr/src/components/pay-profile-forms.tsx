"use client";

import type {
  EmployeePayProfilePublic,
  PayrollDepartmentSettingPublic,
} from "@barrelsgd/api-client";
import {
  saveDepartmentDefaultAction,
  savePayProfileAction,
} from "@/app/[orgSlug]/payroll/setup-actions";
import type { Choice } from "@/components/pay-setup-fields";
import {
  PayField,
  PaySelect,
  PaySetupForm,
} from "@/components/pay-setup-fields";
import { CheckboxField } from "@/components/setup-field";

export function DepartmentDefaultForm({
  department,
  orgSlug,
}: {
  department: PayrollDepartmentSettingPublic;
  orgSlug: string;
}) {
  return (
    <PaySetupForm
      action={saveDepartmentDefaultAction}
      hidden={{ department_id: department.department_id }}
      keep
      label={`Save ${department.department_name}`}
      orgSlug={orgSlug}
    >
      <CheckboxField
        defaultChecked={department.shift_worker_default}
        id={`shift-${department.department_id}`}
        name="shift_worker_default"
      >
        Staff here are shift workers
      </CheckboxField>
    </PaySetupForm>
  );
}

const SHIFT_CHOICE = { false: "no", true: "yes" } as const;

export function PayProfileForm({
  calendars,
  departmentShifts,
  orgSlug,
  profile,
  reasonVisible,
}: {
  calendars: Choice[];
  /** What the department says, or undefined when it could not be read. */
  departmentShifts?: boolean;
  orgSlug: string;
  profile: EmployeePayProfilePublic;
  reasonVisible: boolean;
}) {
  const usual =
    departmentShifts === undefined
      ? ""
      : ` (${departmentShifts ? "shift worker" : "not a shift worker"})`;
  return (
    <PaySetupForm
      action={savePayProfileAction}
      hidden={{ user_id: profile.user_id }}
      keep
      label={`Save ${profile.employee_name}`}
      orgSlug={orgSlug}
    >
      <PaySelect
        choices={[{ label: "The usual calendar", value: "" }, ...calendars]}
        defaultValue={profile.calendar_id ?? ""}
        label="Pay calendar"
        name="calendar_id"
      />
      <PayField
        defaultValue={profile.calendar_override_reason ?? ""}
        label="Why not paid every two weeks (only for hourly pay)"
        maxLength={300}
        name="calendar_override_reason"
      />
      {reasonVisible ? null : (
        <p className="text-muted-foreground">
          You may not see a reason that is saved already. Left empty, it stays.
        </p>
      )}
      <PaySelect
        choices={[
          { label: `As the department${usual}`, value: "" },
          { label: "Shift worker", value: "yes" },
          { label: "Not a shift worker", value: "no" },
        ]}
        defaultValue={
          profile.shift_worker === null || profile.shift_worker === undefined
            ? ""
            : SHIFT_CHOICE[`${profile.shift_worker}`]
        }
        label="Shift worker"
        name="shift_worker"
      />
      <PayField
        defaultValue={profile.payroll_reference ?? ""}
        label="Payroll reference"
        maxLength={50}
        name="payroll_reference"
      />
    </PaySetupForm>
  );
}
