"use client";

import type { StatusReportPublic } from "@barrelsgd/api-client";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId } from "react";
import { saveStatusAction } from "@/app/[orgSlug]/forms/status/actions";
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
  FormFields,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type { StatusPerson, StatusShift } from "@/lib/daily-status-state";
import {
  NOT_ON_SHIFT,
  PERSONNEL_STATUS_LABELS,
  PERSONNEL_STATUSES,
  SHIFT_LABELS,
  STATUS_NOTES_MAX_LENGTH,
  STATUS_REMARKS_MAX_LENGTH,
  STATUS_TEXT_MAX_LENGTH,
} from "@/lib/daily-status-state";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import { formatRecordDate } from "@/lib/my-record-format";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm, useSavedDraft } from "@/lib/use-kept-form";

const { noun } = FILED_KINDS.status;

/**
 * A daily status report, new or one to finish, for a day and shift that are already
 * chosen. The people come from the published roster, not from attendance, so whoever is
 * not known to be away starts as not confirmed. Each explanation is always shown and only
 * the one that goes with an answer is needed.
 */
export function DailyStatusForm({
  coApprovers,
  date,
  departmentName,
  orgSlug,
  people,
  report,
  shift,
  signature,
}: {
  coApprovers: CoApproverChoices;
  date: string;
  departmentName: string;
  orgSlug: string;
  people: StatusPerson[];
  /** The report that is changed; absent for a new one. */
  report?: StatusReportPublic;
  shift: StatusShift;
  signature: SignatureChoice;
}) {
  const id = useId();
  const { form, pending, sending, state } = useKeptForm(
    saveStatusAction,
    SETUP_FORM_IDLE,
    { keep: true }
  );
  const draft = useSavedDraft(state, report);
  return (
    <AccountForm
      {...form}
      aria-label="Daily status report"
      className="grid max-w-xl gap-5 text-sm"
      state={state}
    >
      <HiddenFields
        values={{
          form_id: draft?.id ?? "",
          org_slug: orgSlug,
          report_date: date,
          shift_code: shift,
          shown_at: draft?.updated_at ?? "",
        }}
      />
      <FormFields sending={sending}>
        <div>
          <p>{departmentName}</p>
          <p className="font-medium">
            {formatRecordDate(date)}, {SHIFT_LABELS[shift]}
          </p>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 font-medium">People on this shift</legend>
          {people.length === 0 ? (
            <p className="text-muted-foreground">
              No one is rostered on this shift.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {people.map((person) => (
                <Person id={id} key={person.userId} person={person} />
              ))}
            </ul>
          )}
        </fieldset>
        <Explain
          id={id}
          label="Absenteeism (optional)"
          name="personnel_summary"
          value={report?.personnel_summary}
        />
        <YesNo
          id={id}
          label="Did all personnel report on time?"
          name="all_personnel_reported_on_time"
          value={report?.all_personnel_reported_on_time}
        />
        <Explain
          id={id}
          label="If not, who and why"
          name="personnel_explanation"
          value={report?.personnel_explanation}
        />
        <YesNo
          id={id}
          label="Were operations affected?"
          name="affected_operations"
          value={report?.affected_operations}
        />
        <Explain
          id={id}
          label="If so, how"
          name="affected_operations_explanation"
          value={report?.affected_operations_explanation}
        />
        <YesNo
          id={id}
          label="Is all equipment operational?"
          name="all_equipment_operational"
          value={report?.all_equipment_operational}
        />
        <Explain
          id={id}
          label="If not, the issue"
          name="equipment_issue_reason"
          value={report?.equipment_issue_reason}
        />
        <Explain
          id={id}
          label="Remedy or action pending"
          name="equipment_remedy_action"
          value={report?.equipment_remedy_action}
        />
        <YesNo
          id={id}
          label="Are all incident or accident reports submitted?"
          name="incident_reports_submitted"
          value={report?.incident_reports_submitted}
        />
        <Explain
          id={id}
          label="If not, why"
          name="incident_explanation"
          value={report?.incident_explanation}
        />
        <Explain
          id={id}
          label="General remarks (optional)"
          maxLength={STATUS_REMARKS_MAX_LENGTH}
          name="general_remarks"
          value={report?.general_remarks}
        />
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
      <SetupMessage state={state} />
    </AccountForm>
  );
}

function Person({ id, person }: { id: string; person: StatusPerson }) {
  const { arrival, departure, name, notes, offRoster, status, userId } = person;
  const field = `${id}-${userId}`;
  return (
    <li className="grid gap-1 px-4 py-3">
      <div className="grid gap-1 sm:grid-cols-2 sm:items-center">
        <label className="wrap-anywhere" htmlFor={field}>
          {name}
        </label>
        <select
          className={SELECT_CLASS}
          defaultValue={status}
          id={field}
          name={`status_${userId}`}
        >
          {PERSONNEL_STATUSES.map((item) => (
            <option key={item} value={item}>
              {PERSONNEL_STATUS_LABELS[item]}
            </option>
          ))}
          {offRoster ? (
            <option value={NOT_ON_SHIFT}>Not on this shift, take off</option>
          ) : null}
        </select>
      </div>
      {offRoster ? (
        <p className="text-muted-foreground">Not on the published roster.</p>
      ) : null}
      <details>
        <summary className="flex min-h-11 w-fit cursor-pointer items-center underline underline-offset-4">
          <span>
            Times and note<span className="sr-only"> of {name}</span>
          </span>
        </summary>
        <div className="grid grid-cols-2 gap-4 pb-1">
          <label className="space-y-1" htmlFor={`${field}-arrival`}>
            <span>Arrived</span>
            <Input
              className="min-h-11"
              defaultValue={arrival}
              id={`${field}-arrival`}
              name={`arrival_${userId}`}
              type="time"
            />
          </label>
          <label className="space-y-1" htmlFor={`${field}-departure`}>
            <span>Left</span>
            <Input
              className="min-h-11"
              defaultValue={departure}
              id={`${field}-departure`}
              name={`departure_${userId}`}
              type="time"
            />
          </label>
          <label className="col-span-2 space-y-1" htmlFor={`${field}-notes`}>
            <span>Note</span>
            <Input
              className="min-h-11"
              defaultValue={notes}
              id={`${field}-notes`}
              maxLength={STATUS_NOTES_MAX_LENGTH}
              name={`notes_${userId}`}
            />
          </label>
        </div>
      </details>
    </li>
  );
}

function YesNo({
  id,
  label,
  name,
  value,
}: {
  id: string;
  label: string;
  name: string;
  value?: boolean | null;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="font-medium">{label}</legend>
      <div className="flex gap-6">
        {[true, false].map((answer) => {
          const word = answer ? "Yes" : "No";
          return (
            <label
              className="flex min-h-11 items-center gap-2"
              htmlFor={`${id}-${name}-${word}`}
              key={word}
            >
              <input
                defaultChecked={value === answer}
                id={`${id}-${name}-${word}`}
                name={name}
                required
                type="radio"
                value={word}
              />
              {word}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function Explain({
  id,
  label,
  maxLength = STATUS_TEXT_MAX_LENGTH,
  name,
  value,
}: {
  id: string;
  label: string;
  maxLength?: number;
  name: string;
  value?: string | null;
}) {
  return (
    <label className="space-y-1" htmlFor={`${id}-${name}`}>
      <span>{label}</span>
      <textarea
        className={`${SELECT_CLASS} py-2`}
        defaultValue={value ?? ""}
        id={`${id}-${name}`}
        maxLength={maxLength}
        name={name}
        rows={2}
      />
    </label>
  );
}
