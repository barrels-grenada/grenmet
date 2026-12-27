"use client";

import type { RosterRuleSetPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  clearDepartmentRulesAction,
  saveRuleSetAction,
} from "@/app/[orgSlug]/setup/roster-rules/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import { displayRuleValue, RULE_GROUPS } from "@/lib/roster-rule-fields";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * Roster rules for the organisation (`departmentId` empty) or one department.
 * A plain form with a server action: it submits with scripts off. A blank
 * limit switches that rule off.
 */
export function RuleSetForm({
  departmentId = "",
  orgSlug,
  rules,
  saveLabel,
}: {
  departmentId?: string;
  orgSlug: string;
  rules: RosterRuleSetPublic;
  saveLabel: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveRuleSetAction.bind(null, orgSlug, departmentId),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-2xl gap-5" state={state}>
      <label htmlFor={`${id}-pattern`}>
        Work pattern
        <select
          className={SELECT_CLASS}
          defaultValue={rules.work_pattern}
          id={`${id}-pattern`}
          name="work_pattern"
        >
          <option value="ROTATION">Rotation (consecutive-shift rule)</option>
          <option value="WEEKDAYS">Monday to Friday (D shift)</option>
        </select>
      </label>
      <label htmlFor={`${id}-worker`}>
        Staff are
        <select
          className={SELECT_CLASS}
          defaultValue={rules.worker_type}
          id={`${id}-worker`}
          name="worker_type"
        >
          <option value="SHIFT">Shift workers</option>
          <option value="NON_SHIFT">Non-shift staff</option>
        </select>
      </label>
      {RULE_GROUPS.map((group) => (
        <fieldset className="grid gap-3" key={group.title}>
          <legend className="font-medium">{group.title}</legend>
          <p className="text-muted-foreground text-sm">{group.description}</p>
          {group.title === "Overtime rate bands" ? (
            <CheckboxField
              defaultChecked={rules.overtime_bands_enabled}
              id={`${id}-overtime`}
              name="overtime_bands_enabled"
            >
              Count overtime by rate band
            </CheckboxField>
          ) : null}
          {group.fields.map((field) => (
            <label htmlFor={`${id}-${field.key}`} key={field.key}>
              {field.label}
              <Input
                defaultValue={displayRuleValue(rules[field.key])}
                id={`${id}-${field.key}`}
                inputMode={field.kind === "int" ? "numeric" : "decimal"}
                name={field.key}
                placeholder={field.optional ? "Off" : undefined}
                required={!field.optional}
              />
            </label>
          ))}
        </fieldset>
      ))}
      <p className="text-muted-foreground text-sm">
        Leave a limit empty to switch that rule off. A broken rule shows a
        warning; a supervisor can still save with a written reason, which is
        recorded.
      </p>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : saveLabel}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Return one department to the organisation's rules. */
export function UseOrganisationRulesForm({
  disabled,
  departmentId,
  orgSlug,
}: {
  departmentId: string;
  disabled: boolean;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    clearDepartmentRulesAction.bind(null, orgSlug, departmentId),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-2xl gap-2" state={state}>
      <div>
        <Button disabled={disabled || pending} type="submit" variant="outline">
          Use the organisation rules
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
