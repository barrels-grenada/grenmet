"use client";

import type { AbsenteeReportPublic } from "@barrelsgd/api-client";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { FormEvent } from "react";
import { useId, useRef, useState } from "react";
import { saveAbsenteeAction } from "@/app/[orgSlug]/forms/absentee/actions";
import { AccountForm } from "@/components/account-form";
import { FormButtons } from "@/components/form-parts";
import type {
  CoApproverChoices,
  SignatureChoice,
} from "@/components/leave-request-form";
import {
  CoApproverField,
  SignatureField,
} from "@/components/leave-request-form";
import {
  CheckboxField,
  FormFields,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import {
  ABSENTEE_NOTES_MAX_LENGTH,
  ABSENTEE_REASON_LABELS,
  ABSENTEE_REASONS,
  CONTACT_METHOD_MAX_LENGTH,
  checkAbsenteeFields,
  SHIFT_CODE_MAX_LENGTH,
} from "@/lib/absentee-report-state";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm, useSavedDraft } from "@/lib/use-kept-form";

const { noun } = FILED_KINDS.absentee;

/**
 * An absentee report, new or one to finish. The department is the person's own and is not
 * a field. `people` are the colleagues they may name as absent instead of themselves;
 * empty when they report only for themselves.
 */
export function AbsenteeReportForm({
  account,
  coApprovers,
  departmentName,
  orgSlug,
  people,
  report,
  signature,
}: {
  account: string;
  coApprovers: CoApproverChoices;
  departmentName: string;
  orgSlug: string;
  people: { name: string; userId: string }[];
  /** The report that is changed; absent for a new one. */
  report?: AbsenteeReportPublic;
  signature: SignatureChoice;
}) {
  const id = useId();
  const { form, pending, sending, state } = useKeptForm(
    saveAbsenteeAction,
    SETUP_FORM_IDLE,
    { keep: true }
  );
  const draft = useSavedDraft(state, report);
  const [problem, setProblem] = useState<string | null>(null);
  const [shiftChecked, setShiftChecked] = useState(false);
  // The shift as it was last given to a save, and as the newest draft holds it.
  const [givenShift, setGivenShift] = useState("");
  const [savedShift, setSavedShift] = useState(report?.expected_shift_code);
  const [savedState, setSavedState] = useState(state.draft);
  if (state.draft && state.draft !== savedState) {
    setSavedState(state.draft);
    setSavedShift(givenShift);
    setShiftChecked(false);
  }
  const shift = useRef<HTMLInputElement>(null);

  // The saved shift belongs to the saved day and person, so another one starts empty.
  function startShiftAgain() {
    const field = shift.current;
    // The page may have been read again after a save.
    const saved = [savedShift, report?.expected_shift_code];
    if (!shiftChecked && field && saved.includes(field.value)) {
      field.value = "";
    }
    setShiftChecked(true);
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
    } else {
      setGivenShift(String(data.get("expected_shift_code") ?? "").trim());
      form.onSubmit(event);
    }
  }

  return (
    <AccountForm
      action={form.action}
      aria-label="Absentee report"
      className="grid max-w-md gap-4 text-sm"
      onSubmit={check}
      ref={form.ref}
      state={state}
    >
      <HiddenFields
        values={{
          form_id: draft?.id ?? "",
          org_slug: orgSlug,
          shift_checked: shiftChecked ? "yes" : "",
          shown_at: draft?.updated_at ?? "",
        }}
      />
      <FormFields sending={sending}>
        <div>
          <p>Department</p>
          <p className="font-medium">{departmentName}</p>
        </div>
        {people.length > 0 ? (
          <label className="space-y-1" htmlFor={`${id}-who`}>
            <span>Who was absent</span>
            <select
              aria-describedby={`${id}-who-hint`}
              className={SELECT_CLASS}
              defaultValue={report?.user_id ?? account}
              id={`${id}-who`}
              name="user_id"
              onChange={startShiftAgain}
            >
              <option value={account}>I was</option>
              {people.map((person) => (
                <option key={person.userId} value={person.userId}>
                  {person.name}
                </option>
              ))}
            </select>
            <span className="text-muted-foreground" id={`${id}-who-hint`}>
              Reporting somebody else is for the people who supervise them.
            </span>
          </label>
        ) : null}
        <label className="space-y-1" htmlFor={`${id}-date`}>
          <span>Day of the absence</span>
          <Input
            className="min-h-11"
            defaultValue={report?.report_date}
            id={`${id}-date`}
            name="report_date"
            onChange={startShiftAgain}
            required
            type="date"
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-reason`}>
          <span>Reason</span>
          <select
            className={SELECT_CLASS}
            defaultValue={report?.reason ?? ""}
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
          <label className="space-y-1" htmlFor={`${id}-start`}>
            <span>Absent from (optional)</span>
            <Input
              aria-describedby={`${id}-times`}
              className="min-h-11"
              defaultValue={report?.absence_start_time ?? ""}
              id={`${id}-start`}
              name="start_time"
              type="time"
            />
          </label>
          <label className="space-y-1" htmlFor={`${id}-end`}>
            <span>Until (optional)</span>
            <Input
              aria-describedby={`${id}-times`}
              className="min-h-11"
              defaultValue={report?.absence_end_time ?? ""}
              id={`${id}-end`}
              name="end_time"
              type="time"
            />
          </label>
        </div>
        <p className="text-muted-foreground -mt-2" id={`${id}-times`}>
          Leave both blank for the whole shift. Times after midnight belong to
          the day the shift started.
        </p>
        <label className="space-y-1" htmlFor={`${id}-shift`}>
          <span>Shift that was due (optional)</span>
          <Input
            aria-describedby={`${id}-shift-hint`}
            className="min-h-11"
            defaultValue={report?.expected_shift_code ?? ""}
            id={`${id}-shift`}
            maxLength={SHIFT_CODE_MAX_LENGTH}
            name="expected_shift_code"
            ref={shift}
          />
          <span className="text-muted-foreground" id={`${id}-shift-hint`}>
            Left blank, it comes from the published roster.
            {savedShift || report?.expected_shift_code
              ? " It is emptied when you change the day, so that it fits the new one."
              : null}
          </span>
        </label>
        <label className="space-y-1" htmlFor={`${id}-notes`}>
          <span>Notes</span>
          <textarea
            aria-describedby={`${id}-notes-hint`}
            className={`${SELECT_CLASS} py-2`}
            defaultValue={report?.notes ?? ""}
            id={`${id}-notes`}
            maxLength={ABSENTEE_NOTES_MAX_LENGTH}
            name="notes"
            rows={3}
          />
          <span className="text-muted-foreground" id={`${id}-notes-hint`}>
            Needed for uncertified sick and for illness on the job.
          </span>
        </label>
        <fieldset className="grid gap-2">
          <legend className="font-medium">Supervisor contact</legend>
          <CheckboxField
            defaultChecked={report?.contact_attempted}
            id={`${id}-contacted`}
            name="contact_attempted"
          >
            I contacted my supervisor
          </CheckboxField>
          <label className="space-y-1" htmlFor={`${id}-method`}>
            <span>How (optional)</span>
            <Input
              className="min-h-11"
              defaultValue={report?.contact_method ?? ""}
              id={`${id}-method`}
              maxLength={CONTACT_METHOD_MAX_LENGTH}
              name="contact_method"
            />
          </label>
        </fieldset>
        <CoApproverField choices={coApprovers} id={id} />
        <SignatureField
          href={`/${orgSlug}/me/signature`}
          id={id}
          signature={signature}
          subject={noun}
        />
      </FormFields>
      <FormButtons
        canSign={signature.state === "saved"}
        noun={noun}
        pending={pending}
      />
      {problem ? <p role="alert">{problem}</p> : <SetupMessage state={state} />}
    </AccountForm>
  );
}
