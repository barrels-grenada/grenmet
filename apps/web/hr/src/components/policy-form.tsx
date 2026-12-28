"use client";

import type { PolicyPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { savePolicyAction } from "@/app/[orgSlug]/setup/policies/actions";
import { AccountForm } from "@/components/account-form";
import { CheckboxField, SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * One approval policy: two ticks and a Save. A plain form with a Server Action,
 * so it works with scripts off. The code box is only needed to make a policy
 * weaker; the API decides that, so the box is always offered.
 */
export function PolicyForm({
  label,
  orgSlug,
  policy,
}: {
  label: string;
  orgSlug: string;
  policy: PolicyPublic;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    savePolicyAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-md gap-2" state={state}>
      <input name="key" type="hidden" value={policy.key} />
      <CheckboxField
        defaultChecked={policy.allow_self_approval}
        id={`${id}-self`}
        name="self"
      >
        People can approve their own requests
      </CheckboxField>
      <CheckboxField
        defaultChecked={policy.require_distinct_approvers}
        id={`${id}-distinct`}
        name="distinct"
      >
        A different person at each stage
      </CheckboxField>
      <label htmlFor={`${id}-code`}>
        Authenticator code (only to make approval less strict)
        <Input
          autoComplete="one-time-code"
          id={`${id}-code`}
          inputMode="numeric"
          name="code"
        />
      </label>
      <div>
        <Button aria-label={`Save ${label}`} disabled={pending} type="submit">
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
