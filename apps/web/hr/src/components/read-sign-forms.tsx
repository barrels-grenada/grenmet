"use client";

import type { ReadSignDepartment } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  publishReadSignAction,
  remindReadSignAction,
  withdrawReadSignAction,
} from "@/app/[orgSlug]/read-and-sign/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import type { PublishState } from "@/lib/read-sign-state";
import { PUBLISH_IDLE } from "@/lib/read-sign-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * Put out a document, or a new version of `documentId`. A plain form with a
 * file, so it works with scripts off.
 */
export function PublishReadSign({
  audience,
  canAskEveryone,
  departments,
  documentId = null,
  orgSlug,
  today,
}: {
  /** Who the last version went to: chosen again for a new one. */
  audience?: { departments: string[]; everyone: boolean };
  canAskEveryone: boolean;
  departments: ReadSignDepartment[];
  documentId?: string | null;
  orgSlug: string;
  today: string;
}) {
  const id = useId();
  const start: PublishState = {
    ...PUBLISH_IDLE,
    values: { ...PUBLISH_IDLE.values, ...audience },
  };
  const [state, action, pending] = useActionState(publishReadSignAction, start);
  const { values } = state;
  const isNew = documentId === null;
  return (
    <AccountForm
      action={action}
      aria-label={isNew ? "Put out a document" : "Put out a new version"}
      className="grid max-w-md gap-5 text-sm"
      state={state}
    >
      <HiddenFields
        values={{ document_id: documentId ?? "", org_slug: orgSlug }}
      />
      {isNew ? (
        <label className="space-y-1" htmlFor={`${id}-title`}>
          <span>Title</span>
          <Input
            className="min-h-11"
            defaultValue={values.title}
            id={`${id}-title`}
            maxLength={255}
            name="title"
            required
          />
        </label>
      ) : null}
      <label className="space-y-1" htmlFor={`${id}-file`}>
        <span>File (PDF, PNG, JPEG, WebP or TIFF, up to 8 MB)</span>
        <Input
          accept="application/pdf,image/png,image/jpeg,image/webp,image/tiff"
          className="min-h-11"
          id={`${id}-file`}
          name="file"
          required
          type="file"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-due`}>
        <span>Confirm by</span>
        <Input
          className="min-h-11"
          defaultValue={values.dueOn}
          id={`${id}-due`}
          min={today}
          name="due_on"
          required
          type="date"
        />
      </label>
      <fieldset className="space-y-1">
        <legend>Who must read it</legend>
        {canAskEveryone ? (
          <CheckboxField
            defaultChecked={values.everyone}
            id={`${id}-everyone`}
            name="everyone"
          >
            Everybody in the organisation
          </CheckboxField>
        ) : null}
        {canAskEveryone ? (
          <p className="text-muted-foreground">Or only these departments:</p>
        ) : null}
        {departments.map((department) => (
          <label
            className="flex min-h-11 items-center gap-2"
            key={department.id}
          >
            <input
              defaultChecked={values.departments.includes(department.id)}
              name="department_ids"
              type="checkbox"
              value={department.id}
            />
            {department.name}
          </label>
        ))}
        <p className="text-muted-foreground">
          People who join later are asked too.
        </p>
      </fieldset>
      <label className="space-y-1" htmlFor={`${id}-note`}>
        <span>
          {isNew
            ? "Note for the readers (optional)"
            : "What changed (optional)"}
        </span>
        <Input
          className="min-h-11"
          defaultValue={values.note}
          id={`${id}-note`}
          maxLength={1000}
          name="change_note"
        />
      </label>
      <p className="text-muted-foreground">
        {isNew
          ? "Everybody you choose gets a message at once."
          : "Everybody you choose is asked again, also those who confirmed the last version."}
      </p>
      <div>
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Sending…" : "Put it out"}
        </Button>
      </div>
      {state.message ? <p role="alert">{state.message}</p> : null}
    </AccountForm>
  );
}

export function RemindReadSign({
  documentId,
  orgSlug,
}: {
  documentId: string;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState(
    remindReadSignAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="space-y-2 text-sm" state={state}>
      <HiddenFields values={{ document_id: documentId, org_slug: orgSlug }} />
      <Button className="min-h-11" disabled={pending} type="submit">
        {pending ? "Sending…" : "Remind who has not confirmed"}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function WithdrawReadSign({
  documentId,
  orgSlug,
}: {
  documentId: string;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState(
    withdrawReadSignAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      action={action}
      className="space-y-2 pt-3 text-sm"
      state={state}
    >
      <HiddenFields values={{ document_id: documentId, org_slug: orgSlug }} />
      <p>
        Nobody is asked to read it any more. The confirmations you have stay.
        You cannot undo this.
      </p>
      <CheckboxField id={`${id}-sure`} name="sure">
        Yes, withdraw this document
      </CheckboxField>
      <Button
        className="min-h-11"
        disabled={pending}
        type="submit"
        variant="outline"
      >
        {pending ? "Saving…" : "Withdraw"}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
