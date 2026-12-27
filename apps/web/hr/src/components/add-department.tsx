"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { addDepartmentAction } from "@/app/[orgSlug]/setup/departments/actions";
import { AccountForm } from "@/components/account-form";
import type { AddDepartmentState } from "@/lib/add-department-state";
import { ADD_DEPARTMENT_IDLE } from "@/lib/add-department-state";
import { DEPARTMENT_NAME_MAX } from "@/lib/setup-sections";

/**
 * Add a department: one field. A plain form with a server action, so it
 * submits with scripts off. The department code is made from the name by the
 * server.
 */
export function AddDepartment({ orgSlug }: { orgSlug: string }) {
  const id = useId();
  const [state, action, pending] = useActionState<AddDepartmentState, FormData>(
    addDepartmentAction.bind(null, orgSlug),
    ADD_DEPARTMENT_IDLE
  );

  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      <label htmlFor={`${id}-name`}>
        Department name
        <Input
          autoComplete="off"
          id={`${id}-name`}
          maxLength={DEPARTMENT_NAME_MAX}
          name="name"
          required
        />
      </label>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Add department"}
        </Button>
      </div>
      {state.message ? (
        <p role={state.status === "error" ? "alert" : "status"}>
          {state.message}
        </p>
      ) : null}
    </AccountForm>
  );
}
