"use client";

import type { HandoverCorrection } from "@barrelsgd/api-client";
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
import { addHandoverCorrection } from "./actions";
import { NO_ANSWER } from "./no-answer";

export function CorrectionForm({
  handoverId,
  seenCorrections,
  seenRemovals,
}: {
  handoverId: string;
  seenCorrections: number;
  seenRemovals: number;
}) {
  const id = useId();
  // Keep the counts from when typing began, even if another form refreshes the page.
  const [draft, setDraft] = useState<HandoverCorrection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const named = useNamedAction();
  useLeaveQuestion(Boolean(draft));

  return (
    <form
      className="space-y-3 border-t pt-4"
      data-unsent={draft ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft?.text.trim()) {
          setError("Write the correction first.");
          return;
        }
        setError(null);
        start(async () => {
          const outcome = await named((account) =>
            addHandoverCorrection(account, handoverId, draft)
          ).catch(() => NO_ANSWER);
          if ("error" in outcome) setError(outcome.error);
          else setDraft(null);
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Add a correction</FieldLabel>
        <Textarea
          id={id}
          maxLength={2000}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(
              text
                ? {
                    seen_corrections:
                      draft?.seen_corrections ?? seenCorrections,
                    seen_removals: draft?.seen_removals ?? seenRemovals,
                    text,
                  }
                : null
            );
          }}
          readOnly={pending}
          value={draft?.text ?? ""}
        />
        <FieldDescription>
          Your name and the time will appear below both signatures. You cannot
          change the correction afterwards. Use roles instead of names.
        </FieldDescription>
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
      <Button className="min-h-11" disabled={pending} type="submit">
        {pending ? "Saving…" : "Save correction"}
      </Button>
    </form>
  );
}
