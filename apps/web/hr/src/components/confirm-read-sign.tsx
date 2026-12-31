"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState, useId } from "react";
import { confirmReadSignAction } from "@/app/[orgSlug]/me/read-and-sign/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/** The confirmation of one document. A plain form, so it works with scripts off. */
export function ConfirmReadSign({
  orgSlug,
  title,
  versionId,
}: {
  orgSlug: string;
  title: string;
  versionId: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState(
    confirmReadSignAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      action={action}
      aria-label={`Confirm ${title}`}
      className="space-y-2 text-sm"
      state={state}
    >
      <HiddenFields values={{ org_slug: orgSlug, version_id: versionId }} />
      <CheckboxField id={`${id}-understood`} name="understood">
        I have read and understood it
      </CheckboxField>
      <Button className="min-h-11" disabled={pending} type="submit">
        {pending ? "Saving…" : "Confirm with my name"}
      </Button>
      <p className="text-muted-foreground">
        The name on your account and the time are saved. HR and your manager can
        see them.
      </p>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
