"use client";

import type { CataloguePreview, DepartmentSetup } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId } from "react";
import {
  addStandardSetupAction,
  renameDepartmentAction,
} from "@/app/[orgSlug]/setup/departments/actions";
import { AccountForm } from "@/components/account-form";
import { HiddenFields, SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { DEPARTMENT_NAME_MAX } from "@/lib/setup-sections";
import { useKeptForm } from "@/lib/use-kept-form";

const FORM_CLASS = "grid max-w-md min-w-0 gap-3";

export function RenameDepartmentForm({
  department,
  orgSlug,
}: {
  department: DepartmentSetup;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    renameDepartmentAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm {...form} className={FORM_CLASS} state={state}>
      <HiddenFields
        values={{ department: department.id, shown_name: department.name }}
      />
      <label htmlFor={`${id}-name`}>
        Department name
        <Input
          autoComplete="off"
          className="min-h-11"
          defaultValue={department.name}
          id={`${id}-name`}
          key={department.name}
          maxLength={DEPARTMENT_NAME_MAX}
          name="name"
          required
        />
      </label>
      <p className="text-muted-foreground text-sm">
        The new name shows everywhere. Its people, grades and rosters stay as
        they are.
      </p>
      <div>
        <Button className="min-h-11" type="submit">
          {pending ? "Saving…" : "Save name"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Offers what the ready-made setup would add. Shows only its answer when nothing is missing or in the way. */
export function StandardSetupForm({
  missing,
  orgSlug,
  preview,
}: {
  missing: number;
  orgSlug: string;
  preview: CataloguePreview;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    addStandardSetupAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  const blocked = preview.conflicts.length > 0;
  if (missing === 0 && !blocked) {
    return <SetupMessage state={state} />;
  }
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        Ready-made setup
      </h2>
      <p className="max-w-xl text-sm">
        This department lacks {preview.missing_grade_ids.length} grades,{" "}
        {preview.missing_policy_keys.length} approval policies and{" "}
        {preview.missing_workflow_types.length} approval paths of the standard
        setup. Only what is missing is added. Nobody is given a job or a role.
        The new HR policies let nobody approve their own request.
        {preview.missing_policy_keys.includes("cap")
          ? " The one for weather warnings, which every organisation shares, lets a forecaster approve their own warning; a colleague reviews it afterwards."
          : ""}
      </p>
      {blocked ? (
        <ul className="list-disc ps-5 text-sm">
          {preview.conflicts.map((conflict) => (
            <li key={conflict}>{conflict}</li>
          ))}
        </ul>
      ) : null}
      <AccountForm {...form} className={FORM_CLASS} state={state}>
        <HiddenFields values={{ department: preview.department_id }} />
        {blocked ? (
          <p className="text-sm">Solve these first, under Grades.</p>
        ) : (
          <div>
            <Button className="min-h-11" type="submit" variant="outline">
              {pending ? "Adding…" : "Add what is missing"}
            </Button>
          </div>
        )}
        <SetupMessage state={state} />
      </AccountForm>
    </section>
  );
}
