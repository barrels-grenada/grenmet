"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Route } from "next";
import Link from "next/link";
import type { FormEvent } from "react";
import { useActionState, useId, useState } from "react";
import { fileAbsenteeReportAction } from "@/app/[orgSlug]/forms/absentee/actions";
import { RequestIdField } from "@/components/request-id-field";
import type { AbsenteeReportState } from "@/lib/absentee-report-state";
import {
  ABSENTEE_NOTES_MAX_LENGTH,
  ABSENTEE_REASON_LABELS,
  ABSENTEE_REASONS,
  ABSENTEE_REPORT_IDLE,
  CONTACT_METHOD_MAX_LENGTH,
  checkAbsenteeFields,
  SHIFT_CODE_MAX_LENGTH,
} from "@/lib/absentee-report-state";
import { keepOnLoss } from "@/lib/keep-on-loss";
import type { MyShifts } from "@/lib/my-shifts";
import { todayInGrenada } from "@/lib/roster-format";
import type { SignatureChoice } from "./leave-request-form";
import { SignatureField } from "./leave-request-form";
import { RosteredShiftFields } from "./rostered-shift-fields";

const FIELD_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * The absentee report form. A plain form with a server action, so it submits
 * with scripts off; with scripts on it checks the date and times first. The
 * person is the signed-in user and the department is their own, so neither is
 * a field. Signing is a consent checkbox that sends the saved signature version.
 */
const OLD_DAY =
  "This form was opened before today, and its day is still the one from then. Check the day, then send again.";

export function AbsenteeReportForm({
  departmentName,
  orgSlug,
  shifts,
  requestId,
  signature,
  signatureHref,
  today,
}: {
  departmentName: string;
  orgSlug: string;
  /** The person's own published shifts; null when the roster cannot be read. */
  shifts: MyShifts | null;
  /** Made on the server when the form opens; see RequestIdField. */
  requestId: string;
  signature: SignatureChoice;
  /** The portal screen where a signature is saved; absent when not configured. */
  signatureHref?: string;
  /** Today in Grenada: the day the form starts on. */
  today: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<
    AbsenteeReportState,
    FormData
  >(
    keepOnLoss(fileAbsenteeReportAction.bind(null, orgSlug)),
    ABSENTEE_REPORT_IDLE
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [oldDaySeen, setOldDaySeen] = useState(false);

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

  function check(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const reportDate = String(data.get("report_date") ?? "");
    let found = checkAbsenteeFields({
      endTime: String(data.get("end_time") ?? ""),
      reportDate,
      startTime: String(data.get("start_time") ?? ""),
    });
    // The form filled in the day it was opened on: ask once when that has passed.
    if (
      !(found || oldDaySeen) &&
      reportDate === today &&
      today < todayInGrenada()
    ) {
      found = OLD_DAY;
      setOldDaySeen(true);
    }
    setProblem(found);
    if (found) {
      event.preventDefault();
    }
  }

  const message = problem ?? (state.status === "error" ? state.message : "");
  const sent = state.sent ?? {};

  return (
    <form
      action={action}
      aria-describedby={message ? `${id}-message` : undefined}
      className="grid max-w-md gap-4"
      onSubmit={check}
    >
      <RequestIdField requestId={requestId} sent={sent.request_id} />
      <div className="space-y-1">
        <p className="text-sm font-medium">Department</p>
        <p>{departmentName}</p>
      </div>
      <RosteredShiftFields
        dayLabel="Day of the absence"
        dayName="report_date"
        id={id}
        initialDay={sent.report_date || today}
        initialShift={sent.expected_shift_code}
        maxLength={SHIFT_CODE_MAX_LENGTH}
        shiftLabel="Shift you were due to work (optional)"
        shiftName="expected_shift_code"
        shifts={shifts}
      />
      <label className="grid gap-1" htmlFor={`${id}-reason`}>
        Reason
        <select
          className={FIELD_CLASS}
          defaultValue={sent.reason ?? ""}
          id={`${id}-reason`}
          // React does not move a select to a new default; a new one starts there.
          key={sent.reason}
          name="reason"
          required
        >
          <option value="">Choose a reason</option>
          {ABSENTEE_REASONS.map((reason) => (
            <option key={reason} value={reason}>
              {ABSENTEE_REASON_LABELS[reason]}
            </option>
          ))}
        </select>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1" htmlFor={`${id}-start`}>
          Absent from (optional)
          <Input
            defaultValue={sent.start_time}
            id={`${id}-start`}
            name="start_time"
            type="time"
          />
        </label>
        <label className="grid gap-1" htmlFor={`${id}-end`}>
          Until (optional)
          <Input
            defaultValue={sent.end_time}
            id={`${id}-end`}
            name="end_time"
            type="time"
          />
        </label>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-notes`}>
        Notes
        <textarea
          aria-describedby={`${id}-notes-hint`}
          className={`${FIELD_CLASS} py-2`}
          defaultValue={sent.notes}
          id={`${id}-notes`}
          maxLength={ABSENTEE_NOTES_MAX_LENGTH}
          name="notes"
          rows={3}
        />
      </label>
      <p
        className="text-muted-foreground -mt-3 text-sm"
        id={`${id}-notes-hint`}
      >
        Some reasons need a note. If one does, the report is refused until you
        add it.
      </p>
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Supervisor contact</legend>
        <label
          className="flex min-h-11 items-center gap-3"
          htmlFor={`${id}-contacted`}
        >
          <input
            className="size-4"
            defaultChecked={sent.contact_attempted === "on"}
            id={`${id}-contacted`}
            name="contact_attempted"
            type="checkbox"
          />
          I contacted my supervisor
        </label>
        <label className="grid gap-1" htmlFor={`${id}-method`}>
          How (optional)
          <Input
            defaultValue={sent.contact_method}
            id={`${id}-method`}
            maxLength={CONTACT_METHOD_MAX_LENGTH}
            name="contact_method"
          />
        </label>
      </fieldset>
      <SignatureField
        href={signatureHref}
        id={id}
        signature={signature}
        subject="absentee report"
      />
      <div>
        <Button disabled={pending || signature.state !== "saved"} type="submit">
          {pending ? "Sending…" : "Sign and send absentee report"}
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
