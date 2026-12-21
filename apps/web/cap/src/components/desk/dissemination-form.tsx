"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { Loader2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { recordDissemination } from "@/app/desk/alerts/[id]/dissemination-actions";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import {
  DISSEMINATION_CHANNEL_LABELS,
  grenadaInputNow,
  grenadaInputToIso,
} from "@/lib/desk/dissemination";
import type { DeskError } from "@/lib/desk/errors";

const TIME_ERROR: DeskError = {
  items: [],
  kind: "validation",
  status: null,
  title: "Enter the time in Grenada time, for example 14:30 today.",
};

/** An entry cannot be removed, so a repeat after a lost answer stays for good. */
const MAYBE_SAVED: DeskError = {
  items: ["Check the list before you save it again."],
  kind: "unavailable",
  status: null,
  title:
    "The warning service did not answer. This entry may already be recorded.",
};

/**
 * Records a call, radio message or other contact that told someone about this
 * warning. The time is never filled in for the forecaster: a page left open
 * would record the wrong time. Only "Use time now" fills it, on request.
 */
export function DisseminationForm({ alertId }: { alertId: string }) {
  const router = useRouter();
  const idPrefix = useId();
  const channelRef = useRef<HTMLSelectElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<HTMLElement | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<DeskError | null>(null);
  const [recorded, setRecorded] = useState(false);

  // The fieldset is disabled while saving, which drops keyboard focus to the
  // page body. Put it back once the controls are enabled again: a focus call
  // made any earlier would land on a disabled control.
  useEffect(() => {
    if (pending) return;
    focusNext.current?.focus();
    focusNext.current = null;
  }, [pending]);

  function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const when = grenadaInputToIso(String(data.get("disseminated_at") ?? ""));
    setError(null);
    setRecorded(false);
    if (!when) {
      setError(TIME_ERROR);
      return;
    }
    const recipient = String(data.get("recipient") ?? "").trim();
    const note = String(data.get("note") ?? "").trim();
    startTransition(async () => {
      const result = await recordDissemination(alertId, {
        channel: String(data.get("channel") ?? ""),
        disseminated_at: when,
        note: note || null,
        recipient: recipient || null,
      }).catch(() => {
        // The connection dropped: the desk's error page would lose what was
        // typed. Failures on the server are already reported there.
        return { error: MAYBE_SAVED, ok: false } as const;
      });
      if (result.ok) {
        form.reset();
        focusNext.current = channelRef.current;
        setRecorded(true);
        router.refresh();
      } else {
        focusNext.current = submitRef.current;
        // No refresh here: with the service or the connection down it would
        // replace this page, and what was typed, with an error page.
        setError(
          result.error.kind === "unavailable" ? MAYBE_SAVED : result.error
        );
      }
    });
  }

  const titleId = `${idPrefix}-title`;
  const helpId = `${idPrefix}-recipient-help`;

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
        Record who was told
      </h3>
      <fieldset className="space-y-3" disabled={pending}>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-channel`}>Channel</Label>
          <NativeSelect
            className="w-full [&_select]:h-11 [&_select]:text-base"
            id={`${idPrefix}-channel`}
            name="channel"
            ref={channelRef}
            required
          >
            <NativeSelectOption value="">Choose a channel</NativeSelectOption>
            {Object.entries(DISSEMINATION_CHANNEL_LABELS).map(
              ([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              )
            )}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-time`}>Time (Grenada time)</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              className="h-11 w-full text-base sm:flex-1"
              id={`${idPrefix}-time`}
              name="disseminated_at"
              ref={timeRef}
              required
              type="datetime-local"
            />
            <Button
              className="min-h-11"
              onClick={() => {
                if (timeRef.current) {
                  timeRef.current.value = grenadaInputNow(new Date());
                }
              }}
              type="button"
              variant="outline"
            >
              Use time now
            </Button>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-recipient`}>
            Who was told (optional)
          </Label>
          <Input
            aria-describedby={helpId}
            className="h-11 text-base"
            id={`${idPrefix}-recipient`}
            maxLength={200}
            name="recipient"
          />
          <p className="text-body-sm text-muted-foreground" id={helpId}>
            A role or office is enough, for example the airport duty officer.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-note`}>Note (optional)</Label>
          <Textarea
            className="min-h-28 text-base"
            id={`${idPrefix}-note`}
            maxLength={2000}
            name="note"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button className="min-h-11" ref={submitRef} type="submit">
            {pending ? (
              <Loader2Icon aria-hidden="true" className="animate-spin" />
            ) : null}
            Record entry
          </Button>
          {pending ? (
            <span className="text-body-sm text-muted-foreground">Saving…</span>
          ) : null}
        </div>
      </fieldset>
      <p className="text-body-sm text-muted-foreground">
        A saved entry cannot be changed or removed. Leave out personal phone
        numbers.
      </p>
      <DeskErrorNotice error={error} />
      {error === MAYBE_SAVED ? (
        <a
          className="text-body-sm text-info inline-flex min-h-11 items-center underline"
          href={`/desk/alerts/${alertId}`}
          rel="noreferrer"
          target="_blank"
        >
          Check the list in a new tab
        </a>
      ) : null}
      <p className="text-body-sm" role="status">
        {recorded ? "Recorded." : null}
      </p>
    </form>
  );
}
