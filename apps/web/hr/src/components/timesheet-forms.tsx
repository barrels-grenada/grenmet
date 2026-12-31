"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId, useState } from "react";
import { deleteDraftAction } from "@/app/[orgSlug]/me/timesheets/actions";
import { sendTimesheetAction } from "@/app/[orgSlug]/me/timesheets/new/actions";
import { AccountForm } from "@/components/account-form";
import type { SignatureChoice } from "@/components/leave-request-form";
import { SignatureField } from "@/components/leave-request-form";
import type { RuleState } from "@/components/rule-reason";
import { RuleReason } from "@/components/rule-reason";
import {
  CheckboxField,
  FormFields,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import { formatRecordDate } from "@/lib/my-record-format";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import type { PlannedLine } from "@/lib/timesheet-shared";
import { REMARKS_MAX, ROWS_MAX } from "@/lib/timesheet-shared";
import { useKeptForm } from "@/lib/use-kept-form";

function HourFields({
  id,
  line,
  row,
}: {
  id: string;
  line?: PlannedLine;
  row: number;
}) {
  return (
    <>
      <label className="grid gap-1" htmlFor={`${id}-worked-${row}`}>
        Hours, break included
        <Input
          className="min-h-11"
          defaultValue={line?.worked ?? ""}
          id={`${id}-worked-${row}`}
          inputMode="decimal"
          name={`worked-${row}`}
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-break-${row}`}>
        Break in hours
        <Input
          className="min-h-11"
          defaultValue={line?.breakHours ?? ""}
          id={`${id}-break-${row}`}
          inputMode="decimal"
          name={`break-${row}`}
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-remarks-${row}`}>
        Remarks
        <Input
          className="min-h-11"
          defaultValue={line?.remarks ?? ""}
          id={`${id}-remarks-${row}`}
          maxLength={REMARKS_MAX}
          name={`remarks-${row}`}
        />
      </label>
    </>
  );
}

const LINE_CLASS = "grid gap-3 rounded-lg border p-4 sm:grid-cols-3";

/**
 * The official time sheet of one period. Every published shift is a line that the
 * person corrects or leaves out; other days are added below. Signed with the saved
 * signature. What was typed stays when sending fails.
 */
export function TimesheetForm({
  departmentName,
  from,
  lines,
  orgSlug,
  signature,
  signatureHref,
  to,
}: {
  departmentName: string;
  from: string;
  lines: readonly PlannedLine[];
  orgSlug: string;
  signature: SignatureChoice;
  signatureHref: string;
  to: string;
}) {
  const id = useId();
  // One empty line is there from the start, for a day without a published shift.
  const [extra, setExtra] = useState(1);
  const { form, pending, sending, state } = useKeptForm<RuleState>(
    sendTimesheetAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  const rows = lines.length + extra;
  const rules = state.rules?.length;
  return (
    <AccountForm {...form} className="grid max-w-3xl gap-5" state={state}>
      <HiddenFields values={{ from, rows: String(rows), to }} />
      <FormFields sending={sending}>
        <div className="space-y-1">
          <p className="text-sm font-medium">Department</p>
          <p>{departmentName}</p>
        </div>
        {lines.map((line, row) => (
          <fieldset className={LINE_CLASS} key={line.date}>
            <legend className="px-1 font-medium">
              {formatRecordDate(line.date)}, shift {line.shift}, {line.planned}{" "}
              h planned
            </legend>
            <input name={`date-${row}`} type="hidden" value={line.date} />
            <HourFields id={id} line={line} row={row} />
            <CheckboxField id={`${id}-out-${row}`} name={`out-${row}`}>
              Leave this day out
            </CheckboxField>
          </fieldset>
        ))}
        {Array.from({ length: extra }, (_, index) => lines.length + index).map(
          (row, index) => (
            <fieldset className={LINE_CLASS} key={row}>
              <legend className="px-1 font-medium">
                Another day {index + 1} (optional)
              </legend>
              <label
                className="grid gap-1 sm:col-span-3"
                htmlFor={`${id}-${row}`}
              >
                Date
                <Input
                  className="min-h-11 sm:max-w-60"
                  id={`${id}-${row}`}
                  max={to}
                  min={from}
                  name={`date-${row}`}
                  type="date"
                />
              </label>
              <HourFields id={id} row={row} />
            </fieldset>
          )
        )}
        <div>
          <Button
            className="min-h-11"
            disabled={rows >= ROWS_MAX}
            onClick={() => setExtra(extra + 1)}
            type="button"
            variant="outline"
          >
            Add another day
          </Button>
        </div>
        <SignatureField
          href={signatureHref}
          id={id}
          signature={signature}
          subject="time sheet"
        />
        <RuleReason
          id={id}
          label="Reason for sending it anyway"
          state={state}
        />
      </FormFields>
      <div>
        <Button
          className="min-h-11"
          disabled={signature.state !== "saved"}
          type="submit"
        >
          {rules ? "Sign and send it anyway" : "Sign and send time sheet"}
        </Button>
      </div>
      {pending ? <p role="status">Sending…</p> : null}
      {rules ? null : <SetupMessage state={state} />}
    </AccountForm>
  );
}

/** Deletes a draft that was never sent. */
export function DeleteDraftForm({
  label,
  orgSlug,
  timesheetId,
}: {
  label: string;
  orgSlug: string;
  timesheetId: string;
}) {
  const { form, pending, state } = useKeptForm<SetupFormState>(
    deleteDraftAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm {...form} className="grid gap-1" state={state}>
      <HiddenFields values={{ timesheet_id: timesheetId }} />
      <div>
        <Button
          aria-label={`Delete the draft ${label}`}
          className="min-h-11"
          type="submit"
          variant="outline"
        >
          {pending ? "Deleting…" : "Delete draft"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
