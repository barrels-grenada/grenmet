"use client";

import type { GradeSetup } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { addStaffAction } from "@/app/[orgSlug]/staff/actions";
import { AccountForm } from "@/components/account-form";
import type { AddStaffState } from "@/lib/add-staff-state";
import { ADD_STAFF_IDLE } from "@/lib/add-staff-state";

const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * Add staff in one step (#3237). A plain form with a server action, inside a
 * `details` element, so it opens and submits with scripts off. The department
 * comes from the chosen grade.
 */
export function AddStaff({
  grades,
  orgSlug,
}: {
  grades: GradeSetup[];
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<AddStaffState, FormData>(
    addStaffAction.bind(null, orgSlug),
    ADD_STAFF_IDLE
  );
  const active = grades.filter((grade) => grade.is_active);

  return (
    <details className="rounded-lg border" open={state.status !== "idle"}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center px-4 font-medium">
        Add staff
      </summary>
      <AccountForm
        action={action}
        className="grid max-w-md gap-3 px-4 pb-4"
        state={state}
      >
        <label htmlFor={`${id}-email`}>
          Email address
          <Input
            autoComplete="off"
            id={`${id}-email`}
            name="email"
            required
            type="email"
          />
        </label>
        <label htmlFor={`${id}-first`}>
          First name (optional)
          <Input id={`${id}-first`} maxLength={100} name="first_name" />
        </label>
        <label htmlFor={`${id}-last`}>
          Last name (optional)
          <Input id={`${id}-last`} maxLength={100} name="last_name" />
        </label>
        <label htmlFor={`${id}-grade`}>
          Department and grade
          <select
            className={SELECT_CLASS}
            defaultValue=""
            id={`${id}-grade`}
            name="grade"
            required
          >
            <option value="">Choose a department and grade</option>
            {active.map((grade) => (
              <option key={grade.id} value={grade.id}>
                {grade.department_id} — {grade.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground text-sm">
          A new person gets the staff role and an invitation by email that works
          for 7 days. Other roles are granted in GMS Admin for now.
        </p>
        <div>
          <Button disabled={pending} type="submit">
            {pending ? "Saving…" : "Add staff"}
          </Button>
        </div>
        {state.message ? (
          <p role={state.status === "error" ? "alert" : "status"}>
            {state.status === "error"
              ? state.message
              : `Done. ${state.message}`}
          </p>
        ) : null}
      </AccountForm>
    </details>
  );
}
