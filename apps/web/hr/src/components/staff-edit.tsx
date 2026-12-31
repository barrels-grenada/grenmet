"use client";

import type {
  DepartmentSetup,
  GradeSetup,
  StaffRecord,
} from "@barrelsgd/api-client";
import { Button, buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import { Pencil } from "lucide-react";
import { useActionState, useId } from "react";
import {
  changeStatusAction,
  moveStaffAction,
} from "@/app/[orgSlug]/staff/[userId]/actions";
import { AccountForm } from "@/components/account-form";
import { SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

const STATUS_OPTIONS = [
  { value: "ACTIVE", label: "Active" },
  { value: "INACTIVE", label: "Inactive" },
  { value: "TERMINATED", label: "Ended" },
] as const;

/**
 * Edits on a staff record: status and department/grade. Plain forms with
 * Server Actions, so they work with scripts off. Each shows for every reader;
 * the API refuses a person without that action's own key and the refusal is
 * shown. Nothing here decides access.
 */
export function StaffEdit({
  departments,
  grades,
  member,
  orgSlug,
}: {
  /** Names for the grade list; without them a grade shows its label alone, never an id. */
  departments: DepartmentSetup[];
  grades: GradeSetup[];
  member: StaffRecord;
  orgSlug: string;
}) {
  const id = useId();
  const [statusState, statusAction, statusPending] = useActionState<
    SetupFormState,
    FormData
  >(changeStatusAction.bind(null, orgSlug, member.user_id), SETUP_FORM_IDLE);
  const [moveState, moveAction, movePending] = useActionState<
    SetupFormState,
    FormData
  >(moveStaffAction.bind(null, orgSlug, member.user_id), SETUP_FORM_IDLE);
  const active = grades.filter((grade) => grade.is_active);
  const departmentNames = new Map(
    departments.map((department) => [department.id, department.name])
  );

  return (
    <details open={Boolean(statusState.message || moveState.message)}>
      <summary
        className={cn(
          buttonVariants({ variant: "outline" }),
          "absolute end-0 top-0 min-h-11 cursor-pointer list-none px-3 [&::-webkit-details-marker]:hidden"
        )}
      >
        <Pencil aria-hidden="true" />
        Edit
      </summary>
      <section
        aria-label="Change this record"
        className="border-border mt-4 flex flex-col gap-4 rounded-lg border p-4 [&_button]:min-h-11"
      >
        <AccountForm
          action={statusAction}
          className="grid max-w-md min-w-0 gap-3"
          state={statusState}
        >
          <label htmlFor={`${id}-status`}>
            Employment status
            <select
              className={SELECT_CLASS}
              defaultValue={member.employment_status ?? "ACTIVE"}
              id={`${id}-status`}
              // The form goes back to its first choice after saving: that is the new one.
              key={member.employment_status}
              name="status"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-muted-foreground text-sm">
            Any change of status ends the person&apos;s roles here, and
            reinstating does not bring them back. You cannot change your own
            status.
          </p>
          <div>
            <Button disabled={statusPending} type="submit">
              {statusPending ? "Saving…" : "Save status"}
            </Button>
          </div>
          <SetupMessage state={statusState} />
        </AccountForm>
        {active.length > 0 ? (
          <AccountForm
            action={moveAction}
            className="grid max-w-md min-w-0 gap-3"
            state={moveState}
          >
            <label htmlFor={`${id}-grade`}>
              Department and grade
              <select
                className={SELECT_CLASS}
                defaultValue={member.grade_id}
                id={`${id}-grade`}
                key={member.grade_id}
                name="grade"
              >
                {active.map((grade) => (
                  <option key={grade.id} value={grade.id}>
                    {departmentNames.has(grade.department_id)
                      ? `${departmentNames.get(grade.department_id)} — ${grade.label}`
                      : grade.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-muted-foreground text-sm">
              Moving to another department ends the person&apos;s roles in this
              organisation and clears their supervisor. Grant roles again at the
              new department.
            </p>
            <div>
              <Button disabled={movePending} type="submit">
                {movePending ? "Saving…" : "Save department and grade"}
              </Button>
            </div>
            <SetupMessage state={moveState} />
          </AccountForm>
        ) : null}
      </section>
    </details>
  );
}
