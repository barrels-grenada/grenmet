"use client";

import type { ShiftCatalogPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { saveShiftAction } from "@/app/[orgSlug]/setup/shifts/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import { SHIFT_CATEGORIES } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

const CATEGORY_LABEL: Record<(typeof SHIFT_CATEGORIES)[number], string> = {
  HOLIDAY: "Public holiday",
  LEAVE: "Leave",
  OFF: "Day off",
  WORK: "Work",
};

/**
 * Add or edit a shift type. The code is chosen once; an edit shows it read
 * only and the server takes it from the path.
 */
export function ShiftForm({
  orgSlug,
  shift,
}: {
  orgSlug: string;
  shift?: ShiftCatalogPublic;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveShiftAction.bind(null, orgSlug, shift?.code ?? ""),
    SETUP_FORM_IDLE
  );
  const submitLabel = shift ? "Save shift type" : "Add shift type";
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      <label htmlFor={`${id}-code`}>
        Code (up to 10 capital letters or numbers)
        <Input
          autoComplete="off"
          defaultValue={shift?.code}
          id={`${id}-code`}
          maxLength={10}
          name="code"
          readOnly={Boolean(shift)}
          required
        />
      </label>
      <label htmlFor={`${id}-label`}>
        Name
        <Input
          autoComplete="off"
          defaultValue={shift?.label}
          id={`${id}-label`}
          maxLength={120}
          name="label"
          required
        />
      </label>
      {shift ? (
        <input name="previous_category" type="hidden" value={shift.category} />
      ) : null}
      <label htmlFor={`${id}-category`}>
        Kind of shift
        <select
          className={SELECT_CLASS}
          defaultValue={shift?.category ?? "WORK"}
          id={`${id}-category`}
          name="category"
        >
          {SHIFT_CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {CATEGORY_LABEL[category]}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${id}-start`}>
        Starts (work shifts)
        <Input
          defaultValue={shift?.start_time ?? ""}
          id={`${id}-start`}
          name="start"
          type="time"
        />
      </label>
      <label htmlFor={`${id}-end`}>
        Ends (work shifts)
        <Input
          defaultValue={shift?.end_time ?? ""}
          id={`${id}-end`}
          name="end"
          type="time"
        />
      </label>
      <CheckboxField
        defaultChecked={shift?.ends_next_day}
        id={`${id}-nextday`}
        name="nextday"
      >
        Ends the next day
      </CheckboxField>
      <label htmlFor={`${id}-break`}>
        Unpaid break (minutes)
        <Input
          defaultValue={shift?.break_minutes ?? 0}
          id={`${id}-break`}
          max={240}
          min={0}
          name="break"
          type="number"
        />
      </label>
      {shift ? (
        <CheckboxField
          defaultChecked={!shift.is_active}
          id={`${id}-inactive`}
          name="inactive"
        >
          Retired (past rosters keep it)
        </CheckboxField>
      ) : null}
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : submitLabel}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
