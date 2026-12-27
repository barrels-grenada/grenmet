"use client";

import type { DepartmentSetup, GradeSetup } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { saveGradeAction } from "@/app/[orgSlug]/setup/grades/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * Add or edit a grade: a plain form with a server action, so it submits with
 * scripts off. Editing keeps the grade's department (the API refuses a move).
 */
export function GradeForm({
  departments,
  grade,
  orgSlug,
}: {
  departments: DepartmentSetup[];
  grade?: GradeSetup;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveGradeAction.bind(null, orgSlug, grade?.id ?? ""),
    SETUP_FORM_IDLE
  );
  let submitLabel = "Add grade";
  if (grade) {
    submitLabel = "Save grade";
  }
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      {grade ? null : (
        <label htmlFor={`${id}-department`}>
          Department
          <select
            className={SELECT_CLASS}
            defaultValue=""
            id={`${id}-department`}
            name="department"
            required
          >
            <option disabled value="">
              Choose a department
            </option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label htmlFor={`${id}-code`}>
        Code (capital letters, numbers, underscores)
        <Input
          autoComplete="off"
          defaultValue={grade?.code}
          id={`${id}-code`}
          maxLength={50}
          name="code"
          required
        />
      </label>
      <label htmlFor={`${id}-label`}>
        Grade name
        <Input
          autoComplete="off"
          defaultValue={grade?.label}
          id={`${id}-label`}
          maxLength={150}
          name="label"
          required
        />
      </label>
      <label htmlFor={`${id}-rank`}>
        Rank (1 to 1000)
        <Input
          defaultValue={grade?.rank}
          id={`${id}-rank`}
          max={1000}
          min={1}
          name="rank"
          required
          type="number"
        />
      </label>
      <label htmlFor={`${id}-band`}>
        Establishment band (optional)
        <Input
          defaultValue={grade?.establishment_band ?? ""}
          id={`${id}-band`}
          maxLength={100}
          name="band"
        />
      </label>
      {grade ? (
        <CheckboxField
          defaultChecked={!grade.is_active}
          id={`${id}-inactive`}
          name="inactive"
        >
          Retired (not offered when adding staff)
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
