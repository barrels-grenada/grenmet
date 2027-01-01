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
  available,
  handoverId,
  seenCorrections,
  seenRemovals,
}: {
  available: boolean;
  handoverId: string;
  seenCorrections: number;
  seenRemovals: number;
}) {
  const id = useId();
  // Keep the counts from when typing began, even if another form refreshes the page.
  const [text, setText] = useState("");
  const [counts, setCounts] = useState<Omit<HandoverCorrection, "text"> | null>(
    null
  );
  const displayed = {
    seen_corrections: seenCorrections,
    seen_removals: seenRemovals,
  };
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const named = useNamedAction();
  useLeaveQuestion(Boolean(text));

  if (!(available || text)) return null;

  return (
    <form
      className="space-y-3 border-t pt-4"
      data-unsent={text ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!available || pending) return;
        if (!text.trim()) {
          setError("Write the correction first.");
          return;
        }
        const snapshot = counts ?? displayed;
        setCounts(snapshot);
        setError(null);
        start(async () => {
          const outcome = await named((account) =>
            addHandoverCorrection(account, handoverId, { ...snapshot, text })
          ).catch(() => NO_ANSWER);
          if ("error" in outcome) {
            setError(outcome.error);
            if ("conflict" in outcome) setCounts(null);
          } else {
            setText("");
            setCounts(null);
          }
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Add a correction</FieldLabel>
        <Textarea
          id={id}
          maxLength={2000}
          onChange={(event) => {
            const next = event.target.value;
            if (!next) setCounts(null);
            else if (!text) setCounts(displayed);
            setText(next);
          }}
          readOnly={pending}
          value={text}
        />
        <FieldDescription>
          Your name and the time will appear below both signatures. You cannot
          change the correction afterwards. Use roles instead of names.
        </FieldDescription>
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
      <Button
        className="min-h-11"
        disabled={pending || !available}
        type="submit"
      >
        {pending ? "Saving…" : "Save correction"}
      </Button>
    </form>
  );
}
