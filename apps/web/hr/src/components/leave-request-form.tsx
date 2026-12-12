"use client";

import type { LeaveType } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Route } from "next";
import Link from "next/link";
import { type FormEvent, useActionState, useId, useState } from "react";
import { requestLeaveAction } from "@/app/[orgSlug]/me/leave/actions";
import {
  checkLeaveDates,
  FORM_LEAVE_TYPES,
  LEAVE_REQUEST_IDLE,
  type LeaveRequestState,
  NOTE_MAX_LENGTH,
  NOTE_REQUIRED,
} from "@/lib/leave-request-state";
import { codeLabel } from "@/lib/my-record-format";

const FIELD_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * The staff leave request form. A plain form with a server action, so it
 * submits with scripts off; with scripts on it checks the dates first. The
 * department is shown from the person's own employment and is not a field.
 */
export function LeaveRequestForm({
  departmentName,
  orgSlug,
}: {
  departmentName: string;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<LeaveRequestState, FormData>(
    requestLeaveAction.bind(null, orgSlug),
    LEAVE_REQUEST_IDLE
  );
  const [leaveType, setLeaveType] = useState("");
  const [start, setStart] = useState("");
  const [dateProblem, setDateProblem] = useState<string | null>(null);
  const noteRequired = NOTE_REQUIRED.has(leaveType as LeaveType);

  if (state.status === "done") {
    return (
      <section aria-labelledby={`${id}-done`} className="space-y-2">
        <h2 className="text-lg font-semibold" id={`${id}-done`}>
          Request sent
        </h2>
        <p role="status">{state.message}</p>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${orgSlug}/me/leave` as Route}
        >
          View my leave requests
        </Link>
      </section>
    );
  }

  function checkDates(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const problem = checkLeaveDates(
      String(data.get("start_date") ?? ""),
      String(data.get("end_date") ?? "")
    );
    setDateProblem(problem);
    if (problem) {
      event.preventDefault();
    }
  }

  const message =
    dateProblem ?? (state.status === "error" ? state.message : "");

  return (
    <form
      action={action}
      aria-describedby={message ? `${id}-message` : undefined}
      className="grid max-w-md gap-4"
      onSubmit={checkDates}
    >
      <div className="space-y-1">
        <p className="text-sm font-medium">Department</p>
        <p>{departmentName}</p>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-type`}>
        Leave type
        <select
          className={FIELD_CLASS}
          id={`${id}-type`}
          name="leave_type"
          onChange={(event) => setLeaveType(event.target.value)}
          required
          value={leaveType}
        >
          <option value="">Choose a leave type</option>
          {FORM_LEAVE_TYPES.map((type) => (
            <option key={type} value={type}>
              {codeLabel(type)}
            </option>
          ))}
        </select>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1" htmlFor={`${id}-start`}>
          First day
          <Input
            id={`${id}-start`}
            name="start_date"
            onChange={(event) => setStart(event.target.value)}
            required
            type="date"
          />
        </label>
        <label className="grid gap-1" htmlFor={`${id}-end`}>
          Last day
          <Input
            id={`${id}-end`}
            min={start || undefined}
            name="end_date"
            required
            type="date"
          />
        </label>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-days`}>
        Days requested (optional)
        <Input
          aria-describedby={`${id}-days-hint`}
          id={`${id}-days`}
          inputMode="decimal"
          min="0.5"
          name="days_requested"
          step="0.5"
          type="number"
        />
      </label>
      <p className="text-muted-foreground -mt-3 text-sm" id={`${id}-days-hint`}>
        Leave blank to count your working days between the dates, without public
        holidays.
      </p>
      <label className="grid gap-1" htmlFor={`${id}-note`}>
        {noteRequired ? "Reason" : "Note (optional)"}
        <textarea
          aria-describedby={`${id}-note-hint`}
          className={`${FIELD_CLASS} py-2`}
          id={`${id}-note`}
          maxLength={NOTE_MAX_LENGTH}
          name="note"
          required={noteRequired}
          rows={3}
        />
      </label>
      <p className="text-muted-foreground -mt-3 text-sm" id={`${id}-note-hint`}>
        {leaveType === "JURY_DUTY"
          ? "Enter the jury summons reference."
          : "Needed for jury duty and other leave."}
      </p>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Sending…" : "Send leave request"}
        </Button>
      </div>
      {message ? (
        <p id={`${id}-message`} role="alert">
          {message}
        </p>
      ) : null}
    </form>
  );
}
