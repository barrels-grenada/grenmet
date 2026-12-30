"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { Loader2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef } from "react";
import { recordPostEventReview } from "@/app/desk/alerts/[id]/post-event-review-actions";
import {
  PermanentSaveStatus,
  usePermanentSave,
} from "@/components/desk/permanent-save";
import type { DeskError } from "@/lib/desk/errors";
import { pageAccount } from "@/lib/desk/page-account";

const BLANK_ERROR: DeskError = {
  items: [],
  kind: "validation",
  status: null,
  title: "Write the note first.",
};

/** A note cannot be removed, so a repeat after a lost answer stays for good. */
const MAYBE_SAVED: DeskError = {
  items: ["Check the notes before you save it again."],
  kind: "unavailable",
  status: null,
  title: "The warning service did not answer. This note may already be saved.",
};

/**
 * Adds a review note to a closed warning. The note is trimmed here, and FastAPI
 * refuses a blank one too.
 */
export function PostEventReviewForm({ alertId }: { alertId: string }) {
  const router = useRouter();
  const idPrefix = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const { error, pending, refuse, save, saved } = usePermanentSave({
    maybeSaved: MAYBE_SAVED,
  });

  function submit(form: HTMLFormElement) {
    const body = String(new FormData(form).get("body") ?? "").trim();
    if (!body) {
      refuse(BLANK_ERROR);
      return;
    }
    save(() => recordPostEventReview(alertId, { body }, pageAccount()), {
      focusAfterFailure: submitRef,
      focusAfterSave: noteRef,
      onSaved: () => {
        form.reset();
        router.refresh();
      },
    });
  }

  const titleId = `${idPrefix}-title`;

  return (
    <form
      aria-labelledby={titleId}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit(event.currentTarget);
      }}
    >
      <h3 className="font-semibold" id={titleId}>
        Add a review note
      </h3>
      <fieldset className="space-y-3" disabled={pending}>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-note`}>Review note</Label>
          <Textarea
            className="min-h-28 text-base"
            id={`${idPrefix}-note`}
            maxLength={4000}
            name="body"
            ref={noteRef}
            required
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button className="min-h-11" ref={submitRef} type="submit">
            {pending ? (
              <Loader2Icon aria-hidden="true" className="animate-spin" />
            ) : null}
            Add review note
          </Button>
          {pending ? (
            <span className="text-body-sm text-muted-foreground">Saving…</span>
          ) : null}
        </div>
      </fieldset>
      <p className="text-body-sm text-muted-foreground">
        A saved note cannot be changed or removed. Leave out personal names and
        phone numbers.
      </p>
      <PermanentSaveStatus
        alertId={alertId}
        checkText="Check the notes in a new tab"
        error={error}
        maybeSaved={MAYBE_SAVED}
        saved={saved}
        savedText="Review note added."
      />
    </form>
  );
}
