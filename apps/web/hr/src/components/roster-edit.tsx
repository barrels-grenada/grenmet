"use client";

import type { ShiftCatalogPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  movePeriodAction,
  saveAssignmentsAction,
} from "@/app/[orgSlug]/roster/actions";
import { AccountForm } from "@/components/account-form";
import type { RosterPerson } from "@/lib/hr-roster-edit";
import type { RosterEditState } from "@/lib/roster-edit-state";
import { ROSTER_EDIT_IDLE } from "@/lib/roster-edit-state";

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

/**
 * Once the API has found roster rule warnings, list each one first, then ask
 * for the reason to go ahead anyway (#3869).
 */
function ReasonField({ id, state }: { id: string; state: RosterEditState }) {
  if (state.status !== "needs-reason") {
    return null;
  }
  const warnings = state.warnings ?? [];
  return (
    <div className="grid gap-3">
      {warnings.length > 0 ? (
        <section aria-label="Roster rule warnings" className="grid gap-1">
          <p className="font-medium">
            {warnings.length === 1
              ? "1 roster rule warning"
              : `${warnings.length} roster rule warnings`}
          </p>
          <ul className="list-disc pl-5 text-sm">
            {warnings.map((warning) => (
              <li key={`${warning.title}-${warning.person}-${warning.days}`}>
                {warning.title}: {warning.person}, {warning.days} (
                {warning.detail})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <label htmlFor={id}>
        Reason for saving anyway (recorded with your name)
        <Input id={id} maxLength={1000} name="reason" required />
      </label>
    </div>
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
  // React 19 resets an uncontrolled form after its action, so what was picked
  // comes back as the default value (#3869). The select is keyed so it is
  // rebuilt with its new default; a changed defaultValue alone is not applied.
  const kept = state.values;

  return (
    <details className="rounded-lg border" open={state.status !== "idle"}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center px-4 font-medium">
        Edit shifts
      </summary>
      <AccountForm
        action={action}
        className="grid max-w-md gap-3 px-4 pb-4"
        state={state}
      >
        <fieldset className="grid gap-2">
          <legend className="font-medium">People</legend>
          {people.map((person) => (
            <label
              className="flex min-h-11 items-center gap-2"
              htmlFor={`${id}-p-${person.userId}`}
              key={person.userId}
            >
              <input
                defaultChecked={kept?.people.includes(person.userId)}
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
            defaultValue={kept?.from}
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
            defaultValue={kept?.to}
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
            defaultValue={kept?.shift ?? ""}
            id={`${id}-shift`}
            key={kept?.shift ?? "none"}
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
      </AccountForm>
    </details>
  );
}

/**
 * Publish or close the period. The page shows each only to a person who holds
 * its key in the department (`roster.period.publish`, `roster.period.close`);
 * FastAPI still checks, and a refusal is shown as it came.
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
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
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
    </AccountForm>
  );
}
