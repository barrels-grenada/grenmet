"use client";

import type { ShiftCatalogPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  movePeriodAction,
  saveAssignmentsAction,
} from "@/app/[orgSlug]/roster/actions";
import type { RosterPerson } from "@/lib/hr-roster-edit";
import {
  ROSTER_EDIT_IDLE,
  type RosterEditState,
} from "@/lib/roster-edit-state";

const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

interface Scope {
  departmentId: string;
  orgSlug: string;
  periodId: string;
}

function Result({ state }: { state: RosterEditState }) {
  if (!state.message) {
    return null;
  }
  return (
    <p role={state.status === "done" ? "status" : "alert"}>{state.message}</p>
  );
}

/** The reason box shows once the API has found roster rule warnings. */
function ReasonField({ id, state }: { id: string; state: RosterEditState }) {
  if (state.status !== "needs-reason") {
    return null;
  }
  return (
    <label htmlFor={id}>
      Reason for saving anyway (recorded with your name)
      <Input id={id} maxLength={1000} name="reason" required />
    </label>
  );
}

/**
 * Bulk assignment: one shift on the chosen people for a run of days. A plain
 * form with a server action inside `details`, so it opens and submits with
 * scripts off. FastAPI checks `roster.manage`; roster rule warnings come back
 * as a request for a written reason, then the same form is sent again.
 */
export function RosterEdit({
  people,
  periodEnd,
  periodStart,
  scope,
  shifts,
}: {
  people: RosterPerson[];
  periodEnd: string;
  periodStart: string;
  scope: Scope;
  shifts: ShiftCatalogPublic[];
}) {
  const id = useId();
  const [state, action, pending] = useActionState<RosterEditState, FormData>(
    saveAssignmentsAction.bind(null, scope),
    ROSTER_EDIT_IDLE
  );

  return (
    <details className="rounded-lg border" open={state.status !== "idle"}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center px-4 font-medium">
        Edit shifts
      </summary>
      <form action={action} className="grid max-w-md gap-3 px-4 pb-4">
        <fieldset className="grid gap-2">
          <legend className="font-medium">People</legend>
          {people.map((person) => (
            <label
              className="flex min-h-11 items-center gap-2"
              htmlFor={`${id}-p-${person.userId}`}
              key={person.userId}
            >
              <input
                id={`${id}-p-${person.userId}`}
                name="people"
                type="checkbox"
                value={person.userId}
              />
              {person.name}
            </label>
          ))}
        </fieldset>
        <label htmlFor={`${id}-from`}>
          First day
          <Input
            id={`${id}-from`}
            max={periodEnd}
            min={periodStart}
            name="from"
            required
            type="date"
          />
        </label>
        <label htmlFor={`${id}-to`}>
          Last day (blank for one day)
          <Input
            id={`${id}-to`}
            max={periodEnd}
            min={periodStart}
            name="to"
            type="date"
          />
        </label>
        <label htmlFor={`${id}-shift`}>
          Shift
          <select
            className={SELECT_CLASS}
            defaultValue=""
            id={`${id}-shift`}
            name="shift"
            required
          >
            <option value="">Choose a shift</option>
            {shifts.map((shift) => (
              <option key={shift.code} value={shift.code}>
                {shift.code}: {shift.label}
              </option>
            ))}
          </select>
        </label>
        <ReasonField id={`${id}-reason`} state={state} />
        <div>
          <Button disabled={pending} type="submit">
            {pending ? "Saving…" : "Save shifts"}
          </Button>
        </div>
        <Result state={state} />
      </form>
    </details>
  );
}

/**
 * Publish or close the period. These are separate keys from editing, so a
 * person who may edit can be refused here; the refusal is shown as it came.
 */
export function RosterMove({
  move,
  scope,
}: {
  move: "publish" | "close";
  scope: Omit<Scope, "periodId"> & { periodId: string };
}) {
  const id = useId();
  const [state, action, pending] = useActionState<RosterEditState, FormData>(
    movePeriodAction.bind(null, { ...scope, move }),
    ROSTER_EDIT_IDLE
  );
  const label = move === "publish" ? "Publish roster" : "Close period";

  return (
    <form action={action} className="grid max-w-md gap-3">
      {move === "publish" ? (
        <p className="text-muted-foreground text-sm">
          Publishing shows this roster to the staff on it and tells them. Later
          changes to a published roster are recorded.
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">
          Closing locks the period: shifts can no longer be changed.
        </p>
      )}
      {move === "publish" ? (
        <ReasonField id={`${id}-reason`} state={state} />
      ) : null}
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Working…" : label}
        </Button>
      </div>
      <Result state={state} />
    </form>
  );
}
