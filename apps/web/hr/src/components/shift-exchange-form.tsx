"use client";

import type { ShiftSwapRequestPublic } from "@barrelsgd/api-client";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { saveExchangeAction } from "@/app/[orgSlug]/forms/shift-exchange/actions";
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
import { FILED_KINDS } from "@/lib/filed-form-shared";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  checkShiftExchangeFields,
  SHIFT_CODE_MAX_LENGTH,
  SHIFT_EXCHANGE_REASON_MAX_LENGTH,
} from "@/lib/shift-exchange-state";
import { useKeptForm, useSavedDraft } from "@/lib/use-kept-form";

const { noun } = FILED_KINDS["shift-exchange"];

/**
 * A shift exchange, new or one to finish. The person who asks is the signed-in one and
 * the department is their own, so neither is a field. The colleague works in the same
 * department.
 */
export function ShiftExchangeForm({
  coApprovers,
  colleagues,
  departmentName,
  exchange,
  orgSlug,
  signature,
}: {
  coApprovers: CoApproverChoices;
  colleagues: { name: string; userId: string }[];
  departmentName: string;
  /** The exchange that is changed; absent for a new one. */
  exchange?: ShiftSwapRequestPublic;
  orgSlug: string;
  signature: SignatureChoice;
}) {
  const id = useId();
  const { form, pending, sending, state } = useKeptForm(
    saveExchangeAction,
    SETUP_FORM_IDLE,
    { keep: true }
  );
  const draft = useSavedDraft(state, exchange);
  const [problem, setProblem] = useState<string | null>(null);

  function check(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const found = checkShiftExchangeFields({
      sourceDate: String(data.get("source_date") ?? ""),
      targetDate: String(data.get("target_date") ?? ""),
    });
    setProblem(found);
    if (found) {
      event.preventDefault();
    } else {
      form.onSubmit(event);
    }
  }

  // A colleague who left the department since is chosen again, not kept silently.
  const chosen = colleagues.some(
    (colleague) => colleague.userId === exchange?.counterpart_user_id
  )
    ? exchange?.counterpart_user_id
    : "";

  return (
    <AccountForm
      action={form.action}
      aria-label="Shift exchange"
      className="grid max-w-md gap-4 text-sm"
      onSubmit={check}
      ref={form.ref}
      state={state}
    >
      <HiddenFields
        values={{
          form_id: draft?.id ?? "",
          org_slug: orgSlug,
          shown_at: draft?.updated_at ?? "",
        }}
      />
      <FormFields sending={sending}>
        <div>
          <p>Department</p>
          <p className="font-medium">{departmentName}</p>
        </div>
        <label className="space-y-1" htmlFor={`${id}-colleague`}>
          <span>Swap with</span>
          <select
            aria-describedby={`${id}-colleague-hint`}
            className={SELECT_CLASS}
            defaultValue={chosen}
            id={`${id}-colleague`}
            name="counterpart_user_id"
            required
          >
            <option value="">Choose a colleague</option>
            {colleagues.map((colleague) => (
              <option key={colleague.userId} value={colleague.userId}>
                {colleague.name}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground" id={`${id}-colleague-hint`}>
            They are asked first, before anybody else approves.
          </span>
        </label>
        <Duty
          date={exchange?.source_date}
          id={id}
          legend="Your duty"
          name="source"
          shift={exchange?.source_shift_code}
        />
        <Duty
          date={exchange?.target_date}
          id={id}
          legend="Your colleague's duty"
          name="target"
          shift={exchange?.target_shift_code}
        />
        <label className="space-y-1" htmlFor={`${id}-reason`}>
          <span>Reason (optional)</span>
          <textarea
            className={`${SELECT_CLASS} py-2`}
            defaultValue={exchange?.reason ?? ""}
            id={`${id}-reason`}
            maxLength={SHIFT_EXCHANGE_REASON_MAX_LENGTH}
            name="reason"
            rows={3}
          />
        </label>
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

function Duty({
  date,
  id,
  legend,
  name,
  shift,
}: {
  date?: string;
  id: string;
  legend: string;
  name: "source" | "target";
  shift?: string;
}) {
  return (
    <fieldset className="grid gap-4 sm:grid-cols-2">
      <legend className="mb-1 font-medium">{legend}</legend>
      <label className="space-y-1" htmlFor={`${id}-${name}-date`}>
        <span>Day</span>
        <Input
          className="min-h-11"
          defaultValue={date}
          id={`${id}-${name}-date`}
          name={`${name}_date`}
          required
          type="date"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-${name}-shift`}>
        <span>Shift code</span>
        <Input
          className="min-h-11"
          defaultValue={shift}
          id={`${id}-${name}-shift`}
          maxLength={SHIFT_CODE_MAX_LENGTH}
          name={`${name}_shift_code`}
          required
        />
      </label>
    </fieldset>
  );
}
