"use client";

import type {
  DepartmentSetup,
  GradeSetup,
  StaffRecord,
} from "@barrelsgd/api-client";
import { Button, buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import { Pencil } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useActionState, useId } from "react";
import {
  changeStatusAction,
  correctEmploymentAction,
  moveStaffAction,
} from "@/app/[orgSlug]/staff/[userId]/actions";
import { AccountForm } from "@/components/account-form";
import { HiddenFields, SetupMessage } from "@/components/setup-field";
import { formatRecordDate } from "@/lib/my-record-format";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

const STATUS_OPTIONS = [
  { value: "ACTIVE", label: "Active" },
  { value: "INACTIVE", label: "Inactive" },
  { value: "TERMINATED", label: "Ended" },
] as const;

export interface EmploymentEdits {
  canEnd: boolean;
  position?: string;
}

function useCorrection() {
  return useActionState<SetupFormState & { typed?: string }, FormData>(
    correctEmploymentAction,
    SETUP_FORM_IDLE
  );
}

const RULES = {
  ahead: [
    "Through the last day, the person can do everything as now.",
    "The roles of this employment end at midnight that night, Grenada time.",
    "Change or clear the day before then and the person keeps them.",
  ],
  ended: [
    "This employment and its roles have ended.",
    "To bring the person back, clear the day, set the status to Active, then give the roles again.",
  ],
  passed: [
    "This day has passed, so the roles of this employment have stopped.",
    "Just after the next midnight they end for good. If you clear or move the day before then, they work again at once.",
  ],
} as const;

/** What the API does with a last day, before it and after it. */
function LastDayRules({
  manage,
  state,
}: {
  manage: string;
  state: keyof typeof RULES;
}) {
  return (
    <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
      {RULES[state].map((rule) => (
        <li key={rule}>{rule}</li>
      ))}
      <li>
        Sign-in, their own HR pages, roles from a membership and access to edit
        websites stay. To stop sign-in and roles at once, use{" "}
        <Link className="underline" href={manage as Route}>
          End staff access
        </Link>
        .
      </li>
    </ul>
  );
}

function lastDayState(member: StaffRecord, today: string): keyof typeof RULES {
  if (!member.end_date || member.end_date >= today) return "ahead";
  return member.employment_status === "ACTIVE" ? "passed" : "ended";
}

/** The API checks each permission over this person again on save. */
export function StaffEdit({
  departments,
  edits,
  grades,
  member,
  orgSlug,
  today,
}: {
  /** Names for the grade list; without them a grade shows its label alone, never an id. */
  departments: DepartmentSetup[];
  edits?: EmploymentEdits;
  grades: GradeSetup[];
  member: StaffRecord;
  orgSlug: string;
  today: string;
}) {
  const id = useId();
  const [statusState, statusAction, statusPending] = useActionState<
    SetupFormState,
    FormData
  >(changeStatusAction, SETUP_FORM_IDLE);
  const [moveState, moveAction, movePending] = useActionState<
    SetupFormState,
    FormData
  >(moveStaffAction, SETUP_FORM_IDLE);
  const [day, saveDay, savingDay] = useCorrection();
  const [position, savePosition, savingPosition] = useCorrection();
  const subject = { org_slug: orgSlug, user_id: member.user_id };
  const saved = member.end_date ?? "";
  const active = grades.filter((grade) => grade.is_active);
  const departmentNames = new Map(
    departments.map((department) => [department.id, department.name])
  );

  return (
    <details
      open={[day, position, statusState, moveState].some((state) =>
        Boolean(state.message)
      )}
    >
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
          <HiddenFields values={subject} />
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
        {edits?.canEnd ? (
          <AccountForm
            action={saveDay}
            className="grid max-w-md min-w-0 gap-3"
            state={day}
          >
            <HiddenFields values={subject} />
            <input name="previous" type="hidden" value={saved} />
            <label htmlFor={`${id}-day`}>
              Last day of employment
              <input
                className={SELECT_CLASS}
                defaultValue={day.typed ?? saved}
                id={`${id}-day`}
                key={JSON.stringify([saved, day.typed])}
                min={member.start_date ?? undefined}
                name="day"
                required
                type="date"
              />
            </label>
            <p>
              {saved
                ? `Saved last day is ${formatRecordDate(saved)}.`
                : "No last day set."}
            </p>
            <LastDayRules
              manage={`/${orgSlug}/staff/${member.user_id}/manage`}
              state={lastDayState(member, today)}
            />
            <label
              className="flex min-h-11 cursor-pointer items-center gap-3"
              htmlFor={`${id}-confirm`}
            >
              <input
                className="size-5 shrink-0"
                id={`${id}-confirm`}
                name="confirm"
                type="checkbox"
                value="yes"
              />
              I have checked this day. Tick it for today, a day that has passed
              (also to clear or move it) and a day more than a year ahead.
            </label>
            <div className="flex flex-wrap gap-2">
              <Button disabled={savingDay} type="submit">
                Save
              </Button>
              {saved ? (
                <Button
                  disabled={savingDay}
                  formNoValidate
                  name="clear"
                  type="submit"
                  value="yes"
                  variant="outline"
                >
                  Clear
                </Button>
              ) : null}
            </div>
            <SetupMessage state={day} />
          </AccountForm>
        ) : null}
        {edits?.position === undefined ? null : (
          <AccountForm
            action={savePosition}
            className="grid max-w-md min-w-0 gap-3"
            state={position}
          >
            <HiddenFields values={subject} />
            <input name="previous" type="hidden" value={edits.position} />
            <label htmlFor={`${id}-position`}>
              Position
              <input
                className={SELECT_CLASS}
                defaultValue={position.typed ?? edits.position}
                id={`${id}-position`}
                key={JSON.stringify([edits.position, position.typed])}
                maxLength={150}
                name="position"
                required
                type="text"
              />
            </label>
            <div>
              <Button disabled={savingPosition} type="submit">
                Save position
              </Button>
            </div>
            <SetupMessage state={position} />
          </AccountForm>
        )}
        {edits && (member.grade_id || member.grade_label) ? (
          <p className="text-muted-foreground text-sm">
            Position comes from the grade. Change the grade to correct it.
          </p>
        ) : null}
        {active.length > 0 ? (
          <AccountForm
            action={moveAction}
            className="grid max-w-md min-w-0 gap-3"
            state={moveState}
          >
            <HiddenFields values={subject} />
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
