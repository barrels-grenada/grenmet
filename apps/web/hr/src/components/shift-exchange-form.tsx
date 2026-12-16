"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Route } from "next";
import Link from "next/link";
import { type FormEvent, useActionState, useId, useState } from "react";
import { fileShiftExchangeAction } from "@/app/[orgSlug]/forms/shift-exchange/actions";
import type { CoApproverChoice } from "@/lib/hr-co-approvers";
import {
  checkShiftExchangeFields,
  SHIFT_CODE_MAX_LENGTH,
  SHIFT_EXCHANGE_IDLE,
  SHIFT_EXCHANGE_REASON_MAX_LENGTH,
  type ShiftExchangeState,
  SWAP_TYPE_LABELS,
  SWAP_TYPES,
} from "@/lib/shift-exchange-state";
import { type SignatureChoice, SignatureField } from "./leave-request-form";

const FIELD_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * The shift exchange form. A plain form with a server action, so it submits
 * with scripts off; with scripts on it checks the days first. The requester is
 * the signed-in user and the department is their own, so neither is a field.
 * The colleague is picked from the same department. Signing is a consent
 * checkbox that sends the saved signature version.
 */
export function ShiftExchangeForm({
  colleagues,
  departmentName,
  orgSlug,
  signature,
  signatureHref,
}: {
  colleagues: CoApproverChoice[];
  departmentName: string;
  orgSlug: string;
  signature: SignatureChoice;
  /** The portal screen where a signature is saved; absent when not configured. */
  signatureHref?: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<ShiftExchangeState, FormData>(
    fileShiftExchangeAction.bind(null, orgSlug),
    SHIFT_EXCHANGE_IDLE
  );
  const [problem, setProblem] = useState<string | null>(null);

  if (state.status === "done") {
    return (
      <section aria-labelledby={`${id}-done`} className="space-y-2">
        <h2 className="text-lg font-semibold" id={`${id}-done`}>
          Exchange sent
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
    const found = checkShiftExchangeFields({
      effectiveDate: String(data.get("effective_date") ?? ""),
      restorationDate: String(data.get("restoration_date") ?? ""),
      sourceDate: String(data.get("source_date") ?? ""),
      targetDate: String(data.get("target_date") ?? ""),
    });
    setProblem(found);
    if (found) {
      event.preventDefault();
    }
  }

  const message = problem ?? (state.status === "error" ? state.message : "");

  if (colleagues.length === 0) {
    return (
      <p className="text-muted-foreground">
        There is no one else in {departmentName} to swap with.
      </p>
    );
  }

  return (
    <form
      action={action}
      aria-describedby={message ? `${id}-message` : undefined}
      className="grid max-w-md gap-4"
      onSubmit={check}
    >
      <div className="space-y-1">
        <p className="text-sm font-medium">Department</p>
        <p>{departmentName}</p>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-colleague`}>
        Swap with
        <select
          className={FIELD_CLASS}
          defaultValue=""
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
      </label>
      <label className="grid gap-1" htmlFor={`${id}-type`}>
        Type of exchange
        <select
          className={FIELD_CLASS}
          defaultValue="TEMPORARY"
          id={`${id}-type`}
          name="swap_type"
          required
        >
          {SWAP_TYPES.map((type) => (
            <option key={type} value={type}>
              {SWAP_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-medium">Your duty</legend>
        <label className="grid gap-1" htmlFor={`${id}-source-date`}>
          Day
          <Input
            id={`${id}-source-date`}
            name="source_date"
            required
            type="date"
          />
        </label>
        <label className="grid gap-1" htmlFor={`${id}-source-shift`}>
          Shift code
          <Input
            id={`${id}-source-shift`}
            maxLength={SHIFT_CODE_MAX_LENGTH}
            name="source_shift_code"
            required
          />
        </label>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-medium">
          Your colleague&apos;s duty
        </legend>
        <label className="grid gap-1" htmlFor={`${id}-target-date`}>
          Day
          <Input
            id={`${id}-target-date`}
            name="target_date"
            required
            type="date"
          />
        </label>
        <label className="grid gap-1" htmlFor={`${id}-target-shift`}>
          Shift code
          <Input
            id={`${id}-target-shift`}
            maxLength={SHIFT_CODE_MAX_LENGTH}
            name="target_shift_code"
            required
          />
        </label>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1" htmlFor={`${id}-effective`}>
          Takes effect (optional)
          <Input id={`${id}-effective`} name="effective_date" type="date" />
        </label>
        <label className="grid gap-1" htmlFor={`${id}-restoration`}>
          Swap back on (optional)
          <Input id={`${id}-restoration`} name="restoration_date" type="date" />
        </label>
      </div>
      <label className="grid gap-1" htmlFor={`${id}-reason`}>
        Reason (optional)
        <textarea
          className={`${FIELD_CLASS} py-2`}
          id={`${id}-reason`}
          maxLength={SHIFT_EXCHANGE_REASON_MAX_LENGTH}
          name="reason"
          rows={3}
        />
      </label>
      <SignatureField
        href={signatureHref}
        id={id}
        signature={signature}
        subject="shift exchange"
      />
      <div>
        <Button disabled={pending || signature.state !== "saved"} type="submit">
          {pending ? "Sending…" : "Sign and send shift exchange"}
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
