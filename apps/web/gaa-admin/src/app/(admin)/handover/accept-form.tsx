"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useId, useState, useTransition } from "react";
import { useLeaveQuestion } from "@/lib/leave-question";
import { useNamedAction } from "@/lib/page-account-client";
import { acceptHandover } from "./actions";
import { NO_ANSWER } from "./no-answer";

/** The incoming person's signature, after the two have talked it through. */
export function AcceptForm({
  handoverId,
  seenRemovals,
}: {
  handoverId: string;
  seenRemovals: number;
}) {
  const id = useId();
  const [remark, setRemark] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const named = useNamedAction();
  const typed = remark.trim() !== "";

  useLeaveQuestion(typed);

  return (
    <form
      className="space-y-3 border-t pt-4"
      data-unsent={typed ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        start(async () => {
          const outcome = await named((account) =>
            acceptHandover(account, handoverId, remark, seenRemovals)
          ).catch(() => NO_ANSWER);
          if ("error" in outcome) setError(outcome.error);
          // Saved, also when the page could not be read again and still shows this form.
          else setRemark("");
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>
          What you agreed or still question (optional)
        </FieldLabel>
        <Textarea
          id={id}
          maxLength={1000}
          onChange={(event) => setRemark(event.target.value)}
          value={remark}
        />
        <FieldDescription>
          Talk it through with the outgoing person first. Write roles, not
          names. You sign with your own account, and everybody who can open this
          page reads what you write.
        </FieldDescription>
      </Field>
      {error ? <FieldError>{error}</FieldError> : null}
      <Button className="min-h-11" disabled={pending} type="submit">
        {pending ? "Signing…" : "Sign and take over"}
      </Button>
    </form>
  );
}
