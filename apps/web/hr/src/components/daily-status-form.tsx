"use client";

import type { StatusStaffingEntry } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Route } from "next";
import Link from "next/link";
import { useActionState, useId } from "react";
import { fileDailyStatusAction } from "@/app/[orgSlug]/forms/status/actions";
import type { DailyStatusState } from "@/lib/daily-status-state";
import {
  DAILY_STATUS_IDLE,
  PERSONNEL_STATUS_LABELS,
  PERSONNEL_STATUSES,
  STATUS_REMARKS_MAX_LENGTH,
  STATUS_TEXT_MAX_LENGTH,
} from "@/lib/daily-status-state";
import { keepOnLoss } from "@/lib/keep-on-loss";
import type { SentFields } from "@/lib/sent-fields";
import type { SignatureChoice } from "./leave-request-form";
import { SignatureField } from "./leave-request-form";
import { RequestIdField } from "./request-id-field";

const FIELD_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

function YesNo({
  id,
  label,
  name,
  sent,
}: {
  id: string;
  label: string;
  name: string;
  /** What a refused report sent. */
  sent: SentFields;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="flex gap-6">
        {["Yes", "No"].map((answer) => (
          <label
            className="flex min-h-11 items-center gap-2"
            htmlFor={`${id}-${name}-${answer}`}
            key={answer}
          >
            <input
              defaultChecked={sent[name] === answer}
              id={`${id}-${name}-${answer}`}
              name={name}
              required
              type="radio"
              value={answer}
            />
            {answer}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Explain({
  id,
  label,
  name,
  sent,
}: {
  id: string;
  label: string;
  name: string;
  /** What a refused report sent. */
  sent: SentFields;
}) {
  return (
    <label className="grid gap-1" htmlFor={`${id}-${name}`}>
      {label}
      <textarea
        className={`${FIELD_CLASS} py-2`}
        defaultValue={sent[name]}
        id={`${id}-${name}`}
        maxLength={STATUS_TEXT_MAX_LENGTH}
        name={name}
        rows={2}
      />
    </label>
  );
}

/**
 * The daily status report form (step 2: the day and shift are already picked
 * and the roster read). A plain form with a server action, so it works with
 * scripts off. Each explanation box is always shown and only the one that goes
 * with an answer is needed; the action checks that. The people listed come
 * from the planned roster, not attendance, so each status starts unconfirmed
 * unless attendance already confirmed it.
 */
export function DailyStatusForm({
  date,
  departmentName,
  entries,
  orgSlug,
  shift,
  requestId,
  signature,
  signatureHref,
}: {
  date: string;
  departmentName: string;
  entries: StatusStaffingEntry[];
  orgSlug: string;
  shift: string;
  /** Made on the server when the form opens; see RequestIdField. */
  requestId: string;
  signature: SignatureChoice;
  signatureHref?: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<DailyStatusState, FormData>(
    keepOnLoss(fileDailyStatusAction.bind(null, orgSlug)),
    DAILY_STATUS_IDLE
  );

  const sent = state.sent ?? {};

  if (state.status === "done") {
    return (
      <section aria-labelledby={`${id}-done`} className="space-y-2">
        <h2 className="text-lg font-semibold" id={`${id}-done`}>
          Report sent
        </h2>
        <p role="status">{state.message}</p>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${orgSlug}/forms` as Route}
        >
          Back to HR forms
        </Link>
      </section>
    );
  }

  return (
    <form
      action={action}
      aria-describedby={state.status === "error" ? `${id}-message` : undefined}
      className="grid max-w-xl gap-4"
    >
      <RequestIdField requestId={requestId} sent={sent.request_id} />
      <input name="report_date" type="hidden" value={date} />
      <input name="shift_code" type="hidden" value={shift} />
      <div className="space-y-1">
        <p className="text-sm font-medium">Department</p>
        <p>
          {departmentName}, {date}, shift {shift}
        </p>
      </div>
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Personnel on this shift</legend>
        {entries.length === 0 ? (
          <p className="text-muted-foreground">
            No one is rostered on this shift.
          </p>
        ) : (
          <ul className="grid gap-2">
            {entries.map((person) => (
              <li
                className="grid gap-1 sm:grid-cols-2 sm:items-center"
                key={person.user_id}
              >
                <label htmlFor={`${id}-${person.user_id}`}>
                  {person.employee_name}
                </label>
                <select
                  className={FIELD_CLASS}
                  defaultValue={
                    sent[`status_${person.user_id}`] ?? person.personnel_status
                  }
                  id={`${id}-${person.user_id}`}
                  // React does not move a select to a new default.
                  key={sent[`status_${person.user_id}`]}
                  name={`status_${person.user_id}`}
                >
                  {PERSONNEL_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {PERSONNEL_STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <YesNo
        id={id}
        label="Did all personnel report on time?"
        name="all_personnel_reported_on_time"
        sent={sent}
      />
      <Explain
        id={id}
        label="If not, who and why"
        name="personnel_explanation"
        sent={sent}
      />
      <YesNo
        id={id}
        label="Were operations affected?"
        name="affected_operations"
        sent={sent}
      />
      <Explain
        id={id}
        label="If so, how"
        name="affected_operations_explanation"
        sent={sent}
      />
      <YesNo
        id={id}
        label="Is all equipment operational?"
        name="all_equipment_operational"
        sent={sent}
      />
      <Explain
        id={id}
        label="If not, the issue"
        name="equipment_issue_reason"
        sent={sent}
      />
      <Explain
        id={id}
        label="Remedy or action pending"
        name="equipment_remedy_action"
        sent={sent}
      />
      <YesNo
        id={id}
        label="Are all incident or accident reports submitted?"
        name="incident_reports_submitted"
        sent={sent}
      />
      <Explain
        id={id}
        label="If not, why"
        name="incident_explanation"
        sent={sent}
      />
      <label className="grid gap-1" htmlFor={`${id}-remarks`}>
        General remarks (optional)
        <textarea
          className={`${FIELD_CLASS} py-2`}
          defaultValue={sent.general_remarks}
          id={`${id}-remarks`}
          maxLength={STATUS_REMARKS_MAX_LENGTH}
          name="general_remarks"
          rows={3}
        />
      </label>
      <SignatureField
        href={signatureHref}
        id={id}
        signature={signature}
        subject="daily status report"
      />
      <div>
        <Button disabled={pending || signature.state !== "saved"} type="submit">
          {pending ? "Sending…" : "Sign and send daily status report"}
        </Button>
      </div>
      {state.status === "error" ? (
        <p id={`${id}-message`} role="alert">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
