"use client";

import type { RosterRuleProfilePublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState, useId } from "react";
import { saveCoverageAction } from "@/app/[orgSlug]/setup/roster-rules/[departmentId]/union/actions";
import { AccountForm } from "@/components/account-form";
import { SELECT_CLASS, SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * One person's union coverage and worker type: a plain form with a server
 * action, so it submits with scripts off. The name is shown, never sent
 * anywhere but the page.
 */
export function UnionCoverageForm({
  departmentId,
  orgSlug,
  profile,
}: {
  departmentId: string;
  orgSlug: string;
  profile: RosterRuleProfilePublic;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveCoverageAction.bind(null, orgSlug, departmentId),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      <input name="user_id" type="hidden" value={profile.user_id} />
      <p className="font-medium">
        {profile.full_name}
        {profile.employee_number ? (
          <span className="text-muted-foreground">
            {" "}
            · {profile.employee_number}
          </span>
        ) : null}
      </p>
      <label className="flex min-h-11 items-center gap-2" htmlFor={`${id}-cov`}>
        <input
          defaultChecked={profile.union_covered}
          id={`${id}-cov`}
          name="union_covered"
          type="checkbox"
        />
        Covered by the union agreement
      </label>
      <label htmlFor={`${id}-type`}>
        Worker type
        <select
          className={SELECT_CLASS}
          defaultValue={profile.worker_type ?? ""}
          id={`${id}-type`}
          name="worker_type"
        >
          <option value="">Department default</option>
          <option value="SHIFT">Shift worker</option>
          <option value="NON_SHIFT">Non-shift</option>
        </select>
      </label>
      <div>
        <Button
          aria-label={`Save union coverage for ${profile.full_name}`}
          disabled={pending}
          type="submit"
        >
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
