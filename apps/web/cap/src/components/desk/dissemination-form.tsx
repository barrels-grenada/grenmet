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
import { useId, useRef } from "react";
import { recordDissemination } from "@/app/desk/alerts/[id]/dissemination-actions";
import {
  PermanentSaveStatus,
  usePermanentSave,
} from "@/components/desk/permanent-save";
import {
  DISSEMINATION_CHANNEL_LABELS,
  grenadaInputNow,
  grenadaInputToIso,
} from "@/lib/desk/dissemination";
import type { DeskError } from "@/lib/desk/errors";
import { pageAccount } from "@/lib/desk/page-account";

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
  const { error, pending, refuse, save, saved } = usePermanentSave({
    maybeSaved: MAYBE_SAVED,
  });

  function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const when = grenadaInputToIso(String(data.get("disseminated_at") ?? ""));
    if (!when) {
      refuse(TIME_ERROR);
      return;
    }
    const recipient = String(data.get("recipient") ?? "").trim();
    const note = String(data.get("note") ?? "").trim();
    save(
      () =>
        recordDissemination(
          alertId,
          {
            channel: String(data.get("channel") ?? ""),
            disseminated_at: when,
            note: note || null,
            recipient: recipient || null,
          },
          pageAccount()
        ),
      {
        focusAfterFailure: submitRef,
        focusAfterSave: channelRef,
        onSaved: () => {
          form.reset();
          router.refresh();
        },
      }
    );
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
      <PermanentSaveStatus
        alertId={alertId}
        checkText="Check the list in a new tab"
        error={error}
        maybeSaved={MAYBE_SAVED}
        saved={saved}
        savedText="Recorded."
      />
    </form>
  );
}
