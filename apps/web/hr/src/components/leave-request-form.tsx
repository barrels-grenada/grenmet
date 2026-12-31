"use client";

import type { LeaveRequestPublic, LeaveType } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import type { FormEvent, ReactNode } from "react";
import { useId, useState } from "react";
import { requestLeaveAction } from "@/app/[orgSlug]/me/leave/actions";
import { AccountForm } from "@/components/account-form";
import { DoneMessage } from "@/components/done-message";
import { FormFields } from "@/components/setup-field";
import type { LeaveRequestState } from "@/lib/leave-request-state";
import {
  checkLeaveDates,
  FORM_LEAVE_TYPES,
  LEAVE_REQUEST_IDLE,
  NOTE_MAX_LENGTH,
} from "@/lib/leave-request-state";
import { codeLabel } from "@/lib/my-record-format";
import { useKeptForm } from "@/lib/use-kept-form";

/** The person's saved signature, as the page read it. */
export type SignatureChoice =
  | { state: "saved"; imageDataUrl: string; version: string }
  | { state: "missing" }
  | { state: "unavailable" };

/** Colleagues offered as co-approvers: only a user ID and a name each. */
export type CoApproverChoices =
  | { state: "ready"; choices: { name: string; userId: string }[] }
  | { state: "not-granted" }
  | { state: "unavailable" };

const FIELD_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * The staff leave request form. A plain form with a server action, so it
 * submits with scripts off; with scripts on it checks the dates first. The
 * department is shown from the person's own employment and is not a field.
 * Co-approvers are plain checkboxes and signing is a consent checkbox that
 * sends the saved signature version shown, so both work with scripts off.
 */
export function LeaveRequestForm({
  coApprovers,
  departmentName,
  noteRequiredTypes,
  orgSlug,
  request,
  signature,
  signatureHref,
}: {
  coApprovers: CoApproverChoices;
  departmentName: string;
  /** Leave types that need a reason, from the API (`leave_note_required_types`). */
  noteRequiredTypes: readonly LeaveType[];
  orgSlug: string;
  /** The returned or unsent request that is changed; absent for a new one. */
  request?: LeaveRequestPublic;
  signature: SignatureChoice;
  /** The screen where the person saves a signature. */
  signatureHref?: string;
}) {
  const id = useId();
  const { form, pending, sending, state } = useKeptForm<LeaveRequestState>(
    requestLeaveAction.bind(null, orgSlug),
    LEAVE_REQUEST_IDLE
  );
  const [leaveType, setLeaveType] = useState<string>(request?.leave_type ?? "");
  const [start, setStart] = useState(request?.start_date ?? "");
  const givenDays = request ? String(Number(request.days_requested)) : "";
  const [days, setDays] = useState(givenDays);
  const [dateProblem, setDateProblem] = useState<string | null>(null);
  const noteRequired = noteRequiredTypes.includes(leaveType as LeaveType);

  if (state.status === "done") {
    return (
      <section aria-labelledby={`${id}-done`} className="space-y-2">
        <h2 className="text-lg font-semibold" id={`${id}-done`}>
          Request sent
        </h2>
        <DoneMessage>{state.message}</DoneMessage>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${orgSlug}/me/leave` as Route}
        >
          View my leave requests
        </Link>
      </section>
    );
  }

  /** Days that were counted for the earlier dates are counted again. */
  function datesChanged() {
    setDays((now) => (now === givenDays ? "" : now));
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
    } else {
      form.onSubmit(event);
    }
  }

  const message =
    dateProblem ?? (state.status === "error" ? state.message : "");

  return (
    <AccountForm
      action={form.action}
      aria-describedby={message ? `${id}-message` : undefined}
      className="grid max-w-md gap-4"
      onSubmit={checkDates}
      ref={form.ref}
      state={state}
    >
      {request ? (
        <>
          <input name="request_id" type="hidden" value={request.id} />
          <input name="shown_at" type="hidden" value={request.updated_at} />
        </>
      ) : null}
      <FormFields sending={sending}>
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
            {(request && !FORM_LEAVE_TYPES.includes(request.leave_type)
              ? [request.leave_type, ...FORM_LEAVE_TYPES]
              : FORM_LEAVE_TYPES
            ).map((type) => (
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
              className="min-h-11"
              defaultValue={request?.start_date}
              id={`${id}-start`}
              name="start_date"
              onChange={(event) => {
                setStart(event.target.value);
                datesChanged();
              }}
              required
              type="date"
            />
          </label>
          <label className="grid gap-1" htmlFor={`${id}-end`}>
            Last day
            <Input
              className="min-h-11"
              defaultValue={request?.end_date}
              id={`${id}-end`}
              min={start || undefined}
              name="end_date"
              onChange={datesChanged}
              required
              type="date"
            />
          </label>
        </div>
        <label className="grid gap-1" htmlFor={`${id}-days`}>
          Days requested (optional)
          <Input
            aria-describedby={`${id}-days-hint`}
            className="min-h-11"
            id={`${id}-days`}
            inputMode="decimal"
            min="0.5"
            name="days_requested"
            onChange={(event) => setDays(event.target.value)}
            step="0.5"
            type="number"
            value={days}
          />
        </label>
        <p
          className="text-muted-foreground -mt-3 text-sm"
          id={`${id}-days-hint`}
        >
          Leave blank to count your working days between the dates, without
          public holidays.
        </p>
        <label className="grid gap-1" htmlFor={`${id}-note`}>
          {noteRequired ? "Reason" : "Note (optional)"}
          <textarea
            aria-describedby={`${id}-note-hint`}
            className={`${FIELD_CLASS} py-2`}
            defaultValue={request?.reason ?? undefined}
            id={`${id}-note`}
            maxLength={NOTE_MAX_LENGTH}
            name="note"
            required={noteRequired}
            rows={3}
          />
        </label>
        <p
          className="text-muted-foreground -mt-3 text-sm"
          id={`${id}-note-hint`}
        >
          {leaveType === "JURY_DUTY"
            ? "Enter the jury summons reference."
            : "Needed for jury duty and other leave."}
        </p>
        {request ? (
          <p className="text-sm">
            Choose your co-approvers again. The approval starts over.
          </p>
        ) : null}
        <CoApproverField choices={coApprovers} id={id} />
        <SignatureField href={signatureHref} id={id} signature={signature} />
      </FormFields>
      <div>
        <Button
          className="min-h-11"
          disabled={signature.state !== "saved"}
          type="submit"
        >
          {pending ? "Sending…" : "Sign and send leave request"}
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

export function CoApproverField({
  choices,
  id,
}: {
  choices: CoApproverChoices;
  id: string;
}) {
  let body: ReactNode;
  if (choices.state === "unavailable") {
    body = (
      <p className="text-muted-foreground text-sm">
        We could not load your colleagues just now. You can send the request
        without co-approvers, or refresh the page to try again.
      </p>
    );
  } else if (choices.state === "not-granted") {
    body = (
      <p className="text-muted-foreground text-sm">
        You cannot choose co-approvers here. Your request goes to your
        department&apos;s approvers.
      </p>
    );
  } else if (choices.choices.length === 0) {
    body = (
      <p className="text-muted-foreground text-sm">
        No colleagues in your department to choose.
      </p>
    );
  } else {
    body = (
      <div className="grid max-h-64 gap-1 overflow-x-hidden overflow-y-auto rounded-md border p-2">
        {choices.choices.map((choice) => (
          <label
            className="flex min-h-11 items-center gap-3 rounded-md px-2"
            htmlFor={`${id}-co-${choice.userId}`}
            key={choice.userId}
          >
            <input
              className="size-4 shrink-0"
              id={`${id}-co-${choice.userId}`}
              name="co_approver_user_ids"
              type="checkbox"
              value={choice.userId}
            />
            <span className="min-w-0 wrap-anywhere">{choice.name}</span>
          </label>
        ))}
      </div>
    );
  }
  return (
    <fieldset aria-describedby={`${id}-co-hint`} className="grid gap-2">
      <legend className="text-sm font-medium">Co-approvers (optional)</legend>
      <p className="text-muted-foreground text-sm" id={`${id}-co-hint`}>
        Everyone you tick must approve before your request goes to your
        department&apos;s approvers.
      </p>
      {body}
    </fieldset>
  );
}

export function SignatureField({
  href,
  id,
  signature,
  subject = "leave request",
}: {
  href: string | undefined;
  id: string;
  signature: SignatureChoice;
  /** What is being signed, in lower case: "leave request", "absentee report". */
  subject?: string;
}) {
  if (signature.state === "unavailable") {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your saved signature just now. Refresh the page to try
        again.
      </p>
    );
  }
  if (signature.state === "missing") {
    return (
      <div className="space-y-1">
        <p className="text-sm font-medium">Signature</p>
        <p className="text-muted-foreground text-sm">
          You need a saved signature to send this {subject}.{" "}
          {href ? (
            <a
              className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
              href={href}
            >
              Save your signature
            </a>
          ) : (
            "You can save it under My signature."
          )}
        </p>
      </div>
    );
  }
  return (
    <fieldset className="grid gap-2">
      <legend className="text-sm font-medium">Signature</legend>
      <Image
        alt="Your saved signature"
        className="bg-background rounded-md border object-contain dark:invert"
        height={90}
        src={signature.imageDataUrl}
        unoptimized
        width={240}
      />
      <input name="signature_version" type="hidden" value={signature.version} />
      <label
        className="flex min-h-11 items-center gap-3"
        htmlFor={`${id}-sign`}
      >
        <input
          className="size-4"
          id={`${id}-sign`}
          name="sign_consent"
          required
          type="checkbox"
        />
        I sign this {subject} with my saved signature.
      </label>
    </fieldset>
  );
}
