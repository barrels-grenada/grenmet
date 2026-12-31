"use client";

import type { RequestStatus } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useId } from "react";
import { deleteDraftAction } from "@/app/[orgSlug]/forms/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import type { DraftKind } from "@/lib/filed-form-shared";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

const BUTTON_CLASS = "min-h-11 aria-disabled:opacity-50";

/** The two ways to end a form: sign and send it, or keep it as a draft. */
export function FormButtons({
  canSign,
  noun,
  pending,
}: {
  /** A signature is saved, so the form can be sent. */
  canSign: boolean;
  noun: string;
  pending: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-3">
      <p className="text-muted-foreground w-full">
        A draft does not keep your co-approvers. Choose them again when you send
        it.
      </p>
      <Button
        className={BUTTON_CLASS}
        disabled={pending || !canSign}
        focusableWhenDisabled
        name="intent"
        type="submit"
        value="send"
      >
        Sign and send {noun}
      </Button>
      <Button
        className={BUTTON_CLASS}
        disabled={pending}
        focusableWhenDisabled
        // A draft needs no signature; the action checks the rest.
        formNoValidate
        name="intent"
        type="submit"
        value="draft"
        variant="outline"
      >
        Save as a draft
      </Button>
    </div>
  );
}

/** Why the form is open again, above its fields. */
export function FormReturned({
  noun,
  reason,
  status,
}: {
  noun: string;
  reason?: string | null;
  status: RequestStatus;
}) {
  return (
    <p className="max-w-md text-sm wrap-anywhere">
      {status === "RETURNED"
        ? `This ${noun} came back to you${reason ? `: ${reason}` : "."}`
        : `This ${noun} was saved but never sent.`}
    </p>
  );
}

/** Deletes a draft that was never sent. */
export function DeleteDraftForm({
  formId,
  kind,
  orgSlug,
}: {
  formId: string;
  kind: DraftKind;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    deleteDraftAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label="Delete this draft"
      className="grid max-w-md gap-3 border-t pt-6 text-sm"
      state={state}
    >
      <HiddenFields values={{ form_id: formId, kind, org_slug: orgSlug }} />
      <CheckboxField id={`${id}-sure`} name="sure">
        Yes, delete this draft
      </CheckboxField>
      <Button
        className={`${BUTTON_CLASS} w-fit`}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
        variant="destructive"
      >
        Delete draft
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
