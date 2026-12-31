"use client";

import type { TrainingRequirementDepartment } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  removeRequirementAction,
  saveRequirementAction,
} from "@/app/[orgSlug]/training/requirements/actions";
import { AccountForm } from "@/components/account-form";
import {
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/** Require a course in one department. A plain form, so it works with scripts off. */
export function AddRequirement({
  courses,
  department,
  orgSlug,
}: {
  courses: string[];
  department: TrainingRequirementDepartment;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState(
    saveRequirementAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      action={action}
      aria-label={`Require training in ${department.name}`}
      className="grid max-w-md gap-4 pt-3 text-sm"
      state={state}
    >
      <HiddenFields
        values={{ department_id: department.id, org_slug: orgSlug }}
      />
      <label className="space-y-1" htmlFor={`${id}-course`}>
        <span>Training</span>
        <Input
          className="min-h-11"
          id={`${id}-course`}
          list={`${id}-courses`}
          maxLength={200}
          name="course_name"
          required
        />
        <span className="text-muted-foreground block">
          Use the same name as on the training records. Medical checks are not
          training: do not add them here.
        </span>
      </label>
      <datalist id={`${id}-courses`}>
        {courses.map((course) => (
          <option key={course} value={course} />
        ))}
      </datalist>
      <label className="space-y-1" htmlFor={`${id}-position`}>
        <span>Who needs it</span>
        <select
          className={SELECT_CLASS}
          defaultValue=""
          id={`${id}-position`}
          name="position"
        >
          <option value="">Everybody in {department.name}</option>
          {department.positions.map((position) => (
            <option key={position} value={position}>
              {position}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1" htmlFor={`${id}-months`}>
        <span>Months it counts (optional)</span>
        <Input
          className="min-h-11"
          id={`${id}-months`}
          inputMode="numeric"
          max={120}
          min={1}
          name="valid_months"
          type="number"
        />
        <span className="text-muted-foreground block">
          Leave empty when it does not end by itself. An earlier end date on the
          certificate always counts.
        </span>
      </label>
      <div>
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Saving…" : "Require this training"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function RemoveRequirement({
  courseName,
  orgSlug,
  requirementId,
}: {
  courseName: string;
  orgSlug: string;
  requirementId: string;
}) {
  const [state, action, pending] = useActionState(
    removeRequirementAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} state={state}>
      <HiddenFields
        values={{ org_slug: orgSlug, requirement_id: requirementId }}
      />
      <Button
        aria-label={`Stop requiring ${courseName}`}
        className="min-h-11"
        disabled={pending}
        type="submit"
        variant="outline"
      >
        {pending ? "Saving…" : "Stop requiring"}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
