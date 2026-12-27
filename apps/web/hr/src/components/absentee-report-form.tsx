"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Route } from "next";
import Link from "next/link";
import type { FormEvent } from "react";
import { useActionState, useId, useState } from "react";
import { fileAbsenteeReportAction } from "@/app/[orgSlug]/forms/absentee/actions";
import { AccountForm } from "@/components/account-form";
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
import type { SignatureChoice } from "./leave-request-form";
import { SignatureField } from "./leave-request-form";

const FIELD_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * The absentee report form. A plain form with a server action, so it submits
 * with scripts off; with scripts on it checks the date and times first. The
 * person is the signed-in user and the department is their own, so neither is
 * a field. Signing is a consent checkbox that sends the saved signature version.
 */
export function AbsenteeReportForm({
  departmentName,
  orgSlug,
  signature,
  signatureHref,
}: {
  departmentName: string;
  orgSlug: string;
  signature: SignatureChoice;
  /** The portal screen where a signature is saved; absent when not configured. */
  signatureHref?: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<
    AbsenteeReportState,
    FormData
  >(fileAbsenteeReportAction.bind(null, orgSlug), ABSENTEE_REPORT_IDLE);
  const [problem, setProblem] = useState<string | null>(null);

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
    const found = checkAbsenteeFields({
      endTime: String(data.get("end_time") ?? ""),
      reportDate: String(data.get("report_date") ?? ""),
      startTime: String(data.get("start_time") ?? ""),
    });
    setProblem(found);
    if (found) {
      event.preventDefault();
    }
  }

  const message = problem ?? (state.status === "error" ? state.message : "");

  return (
    <AccountForm
      action={action}
      aria-describedby={message ? `${id}-message` : undefined}
      className="grid max-w-md gap-4"
      onSubmit={check}
      state={state}
    >
      <div className="space-y-1">
        <p className="text-sm font-medium">Department</p>
        <p>{departmentName}</p>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-date`}>
        Day of the absence
        <Input id={`${id}-date`} name="report_date" required type="date" />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-reason`}>
        Reason
        <select
          className={FIELD_CLASS}
          defaultValue=""
          id={`${id}-reason`}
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
          <Input id={`${id}-start`} name="start_time" type="time" />
        </label>
        <label className="grid gap-1" htmlFor={`${id}-end`}>
          Until (optional)
          <Input id={`${id}-end`} name="end_time" type="time" />
        </label>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-shift`}>
        Shift you were due to work (optional)
        <Input
          id={`${id}-shift`}
          maxLength={SHIFT_CODE_MAX_LENGTH}
          name="expected_shift_code"
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-notes`}>
        Notes
        <textarea
          aria-describedby={`${id}-notes-hint`}
          className={`${FIELD_CLASS} py-2`}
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
            id={`${id}-contacted`}
            name="contact_attempted"
            type="checkbox"
          />
          I contacted my supervisor
        </label>
        <label className="grid gap-1" htmlFor={`${id}-method`}>
          How (optional)
          <Input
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
    </AccountForm>
  );
}
