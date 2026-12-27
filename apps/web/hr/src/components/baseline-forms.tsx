"use client";

import type { StaffSetup } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  saveBalanceAction,
  saveServiceAction,
} from "@/app/[orgSlug]/setup/baseline/actions";
import { AccountForm } from "@/components/account-form";
import { SELECT_CLASS, SetupMessage } from "@/components/setup-field";
import { FORM_LEAVE_TYPES } from "@/lib/leave-request-state";
import { codeLabel } from "@/lib/my-record-format";
import { EMPLOYMENT_TYPES } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

function DateField({
  id,
  label,
  name,
  value,
}: {
  id: string;
  label: string;
  name: string;
  value: string | null | undefined;
}) {
  return (
    <label htmlFor={id}>
      {label}
      <Input
        defaultValue={value ?? ""}
        id={id}
        name={name}
        placeholder="YYYY-MM-DD"
        type="date"
      />
    </label>
  );
}

/** Service dates and employment details: a plain form with a server action. */
export function ServiceForm({
  orgSlug,
  person,
}: {
  orgSlug: string;
  person: StaffSetup;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveServiceAction.bind(null, orgSlug, person.user_id),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      <label htmlFor={`${id}-number`}>
        Employee number
        <Input
          defaultValue={person.employee_number ?? ""}
          id={`${id}-number`}
          maxLength={50}
          name="employeeNumber"
        />
      </label>
      <label htmlFor={`${id}-type`}>
        Employment type
        <select
          className={SELECT_CLASS}
          defaultValue={person.employment_type ?? ""}
          id={`${id}-type`}
          name="employmentType"
        >
          <option value="">Not set</option>
          {EMPLOYMENT_TYPES.map((type) => (
            <option key={type} value={type}>
              {codeLabel(type)}
            </option>
          ))}
        </select>
      </label>
      <DateField
        id={`${id}-start`}
        label="Start date"
        name="start"
        value={person.start_date}
      />
      <DateField
        id={`${id}-continuous`}
        label="Continuous service date"
        name="continuous"
        value={person.continuous_service_date}
      />
      <DateField
        id={`${id}-probation-end`}
        label="Probation end date"
        name="probationEnd"
        value={person.probation_end_date}
      />
      <DateField
        id={`${id}-probation-done`}
        label="Probation completed date"
        name="probationDone"
        value={person.probation_completed_date}
      />
      <label htmlFor={`${id}-source`}>
        Where these dates come from (optional)
        <Input
          defaultValue={person.service_details_source ?? ""}
          id={`${id}-source`}
          maxLength={500}
          name="source"
        />
      </label>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save service details"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Record an audited leave balance (opening balance or a correction). */
export function BalanceForm({
  orgSlug,
  person,
}: {
  orgSlug: string;
  person: StaffSetup;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveBalanceAction.bind(null, orgSlug, person.user_id),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      <label htmlFor={`${id}-type`}>
        Leave type
        <select
          className={SELECT_CLASS}
          defaultValue=""
          id={`${id}-type`}
          name="leaveType"
          required
        >
          <option disabled value="">
            Choose a leave type
          </option>
          {FORM_LEAVE_TYPES.map((type) => (
            <option key={type} value={type}>
              {codeLabel(type)}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${id}-balance`}>
        Balance now (days)
        <Input
          id={`${id}-balance`}
          inputMode="decimal"
          name="balance"
          required
        />
      </label>
      <label htmlFor={`${id}-reason`}>
        Reason (at least 5 characters, recorded in the audit trail)
        <Input
          id={`${id}-reason`}
          maxLength={200}
          minLength={5}
          name="reason"
          required
        />
      </label>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Record balance"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
