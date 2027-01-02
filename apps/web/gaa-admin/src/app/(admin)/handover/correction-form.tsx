"use client";

import type {
  HandoverCorrection,
  HandoverCorrectionPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useContext, useId, useState, useTransition } from "react";
import { useLeaveQuestion } from "@/lib/leave-question";
import { useNamedAction } from "@/lib/page-account-client";
import { addHandoverCorrection } from "./actions";
import { NO_ANSWER } from "./no-answer";
import { HandoverReadFailed } from "./read-handover-records";

export function CorrectionForm({
  available,
  handoverId,
  corrections,
  seenRemovals,
}: {
  available: boolean;
  handoverId: string;
  corrections: readonly HandoverCorrectionPublic[];
  seenRemovals: number;
}) {
  const id = useId();
  // Keep the counts from when typing began, even if another form refreshes the page.
  const [text, setText] = useState("");
  const [counts, setCounts] = useState<Omit<HandoverCorrection, "text"> | null>(
    null
  );
  const displayed = {
    seen_corrections: corrections.length,
    seen_removals: seenRemovals,
  };
  const [error, setError] = useState<string | null>(null);
  const [alreadySaved, setAlreadySaved] = useState(false);
  const readFailed = useContext(HandoverReadFailed);
  const trimmed = text.trim();
  const duplicate =
    trimmed !== "" &&
    corrections.some((entry) => entry.text.trim() === trimmed);
  const [pending, start] = useTransition();
  const named = useNamedAction();
  useLeaveQuestion(Boolean(text));

  if (!(available || text || alreadySaved)) return null;

  return (
    <form
      className="space-y-3 border-t pt-4"
      data-unsent={text ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (readFailed || pending) return;
        if (duplicate) {
          setAlreadySaved(true);
          setError(null);
          setText("");
          setCounts(null);
          return;
        }
        if (!available) return;
        if (!trimmed) {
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
            setAlreadySaved(false);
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
        <p className="text-muted-foreground text-sm" role="status">
          {alreadySaved ? "This correction is already saved." : null}
        </p>
      </Field>
      <Button
        className="min-h-11"
        disabled={readFailed || pending || !(available || duplicate)}
        type="submit"
      >
        {pending ? "Saving…" : "Save correction"}
      </Button>
    </form>
  );
}
