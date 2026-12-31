"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useActionState, useState } from "react";
import { restoreAccountAction } from "@/app/(console)/people/actions";
import { StepUpForm } from "@/components/step-up-form";
import { EMPTY_RESTORE } from "@/lib/restore-account-form";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "America/Grenada",
});

/** Shown only for an account that its owner closed and that is not erased yet. */
export function RestoreAccount({
  closedUntil,
  closureId,
  email,
  userId,
}: {
  closedUntil: string;
  closureId: string;
  email: string;
  userId: string;
}) {
  const [state, action, pending] = useActionState(
    restoreAccountAction,
    EMPTY_RESTORE
  );
  // The refusal that was answered with a right code: its message is out of date.
  const [confirmed, setConfirmed] = useState<unknown>(null);
  return (
    <section
      aria-labelledby="restore-heading"
      className="max-w-2xl space-y-4 rounded-md border p-4"
    >
      <h2 className="text-lg font-semibold" id="restore-heading">
        Deleted by its owner
      </h2>
      <div className="space-y-2 text-sm">
        <p>
          The account is kept until {WHEN.format(new Date(closedUntil))} and can
          be restored until it is erased.
        </p>
        <p>
          Restore it only when you know that the owner asks. Their old password,
          passkeys and Google sign-in stop working, and their verified phone
          number is removed. They sign in with an emailed code, and with their
          authenticator if they use one.
        </p>
      </div>
      <form action={action} className="space-y-4" key={state.attempt}>
        <input name="user_id" type="hidden" value={userId} />
        <input name="closure_id" type="hidden" value={closureId} />
        <div className="space-y-2">
          <Label htmlFor="restore-email">New email address (optional)</Label>
          <Input
            aria-describedby="restore-email-help"
            autoComplete="off"
            defaultValue={state.values.email}
            id="restore-email"
            maxLength={255}
            name="email"
            type="email"
          />
          <p
            className="text-muted-foreground text-sm break-words"
            id="restore-email-help"
          >
            Give one when somebody else can read {email}. Codes then go to the
            new address only.
          </p>
        </div>
        <div className="flex items-start gap-3">
          <input
            aria-describedby="restore-authenticator-help restore-authenticator-later"
            className="mt-1 size-4 shrink-0"
            defaultChecked={state.values.removeAuthenticator}
            id="restore-authenticator"
            name="remove_authenticator"
            type="checkbox"
            value="yes"
          />
          <div className="space-y-1">
            <Label htmlFor="restore-authenticator">
              Also remove the authenticator
            </Label>
            <p
              className="text-muted-foreground text-sm"
              id="restore-authenticator-help"
            >
              Tick this when the owner lost it, or when somebody else may have
              set it up. Whoever reads the mailbox can then sign in with the
              code alone. The owner is told by email.
            </p>
            <p className="text-sm font-medium" id="restore-authenticator-later">
              Ask the owner first. If it is not theirs and you leave it on, they
              cannot sign in, and it cannot be removed after the restore.
            </p>
          </div>
        </div>
        {state.message && confirmed !== state ? (
          <p className="text-destructive text-sm" role="alert">
            {state.message}
          </p>
        ) : null}
        <Button disabled={pending} type="submit">
          {pending ? "Restoring…" : "Restore account"}
        </Button>
      </form>
      {state.stepUp ? (
        <StepUpForm
          attempt={state}
          onVerified={() => setConfirmed(state)}
          passkey={false}
        />
      ) : null}
    </section>
  );
}
