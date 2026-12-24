"use client";

import type { LeaveType } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import type { FormEvent, ReactNode } from "react";
import { useActionState, useId, useState } from "react";
import { requestLeaveAction } from "@/app/[orgSlug]/me/leave/actions";
import { keepOnLoss } from "@/lib/keep-on-loss";
import type { LeaveRequestState } from "@/lib/leave-request-state";
import {
  checkLeaveDates,
  FORM_LEAVE_TYPES,
  LEAVE_REQUEST_IDLE,
  NOTE_MAX_LENGTH,
} from "@/lib/leave-request-state";
import { codeLabel } from "@/lib/my-record-format";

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
  signature,
  signatureHref,
}: {
  coApprovers: CoApproverChoices;
  departmentName: string;
  /** Leave types that need a reason, from the API (`leave_note_required_types`). */
  noteRequiredTypes: readonly LeaveType[];
  orgSlug: string;
  signature: SignatureChoice;
  /** The portal screen where a signature is saved; absent when not configured. */
  signatureHref?: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<LeaveRequestState, FormData>(
    keepOnLoss(requestLeaveAction.bind(null, orgSlug), (data) => ({
      coApprovers: data.getAll("co_approver_user_ids").map(String),
    })),
    LEAVE_REQUEST_IDLE
  );
  const sent = state.sent ?? {};
  // With scripts off a refused request is drawn with what it sent.
  const [leaveType, setLeaveType] = useState(sent.leave_type ?? "");
  const [start, setStart] = useState(sent.start_date ?? "");
  const [dateProblem, setDateProblem] = useState<string | null>(null);
  const noteRequired = noteRequiredTypes.includes(leaveType as LeaveType);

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
          defaultValue={sent.leave_type ?? ""}
          id={`${id}-type`}
          // React does not move a select to a new default; a new one starts there.
          key={sent.leave_type}
          name="leave_type"
          onChange={(event) => setLeaveType(event.target.value)}
          required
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
            defaultValue={sent.start_date}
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
            defaultValue={sent.end_date}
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
          defaultValue={sent.days_requested}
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
          defaultValue={sent.note}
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
      <CoApproverField
        choices={coApprovers}
        id={id}
        ticked={state.coApprovers}
      />
      <SignatureField href={signatureHref} id={id} signature={signature} />
      <div>
        <Button disabled={pending || signature.state !== "saved"} type="submit">
          {pending ? "Sending…" : "Sign and send leave request"}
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

function CoApproverField({
  choices,
  id,
  ticked = [],
}: {
  choices: CoApproverChoices;
  id: string;
  /** The ones a refused request had. */
  ticked?: string[];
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
      <div className="grid max-h-64 gap-1 overflow-y-auto rounded-md border p-2">
        {choices.choices.map((choice) => (
          <label
            className="flex min-h-11 items-center gap-3 rounded-md px-2"
            htmlFor={`${id}-co-${choice.userId}`}
            key={choice.userId}
          >
            <input
              className="size-4"
              defaultChecked={ticked.includes(choice.userId)}
              id={`${id}-co-${choice.userId}`}
              name="co_approver_user_ids"
              type="checkbox"
              value={choice.userId}
            />
            {choice.name}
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
          Save your signature before you send this {subject}.{" "}
          {href ? (
            <a
              className="font-medium underline-offset-4 hover:underline"
              href={href}
            >
              Save it in your staff portal profile
            </a>
          ) : (
            "Save it in your staff portal profile."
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
