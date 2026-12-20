"use client";

// "Block this time" on the agenda: a dialog that adds one `time_off` for one
// provider. It submits the same action as Settings > Hours (saveTimeOffAction),
// so the business-clock rules and the API's field errors are the same. Success
// refreshes the agenda, so the block appears in place. A refusal keeps what was
// typed and names the field at fault.
//
// A block stops new bookings only. Existing bookings in the time stay where
// they are, so the dialog lists the ones it overlaps (for the person chosen)
// and says the owner moves or cancels them by hand.

import { formatTime } from "@barrelsgd/bookings-web/lib/booking-format";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { useRouter } from "next/navigation";
import { useActionState, useCallback, useEffect, useId, useState } from "react";
import { saveTimeOffAction } from "@/app/studio/[orgSlug]/settings/actions";
import {
  INPUT,
  SettingsResult,
} from "@/components/studio/settings/settings-ui";
import type { BlockBooking } from "@/lib/agenda-blocks";
import { overlappingBookings } from "@/lib/agenda-blocks";
import { keepValuesOnSubmit } from "@/lib/keep-values";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import type { TimeOffFieldErrors, TimeOffState } from "@/lib/time-off";

// The design spec's minimum touch target.
const TARGET = "min-h-11";
/** Matches the API's limit on a reason (`BookingExceptionCreate`). */
const REASON_MAX_CHARS = 200;
/** The default block when the agenda opens on a day: nine to ten on the business clock. */
const DEFAULT_START = "09:00";
const DEFAULT_END = "10:00";
const SAVED_NOTICE = "Time blocked. It shows below.";

export interface BlockTimeProvider {
  id: string;
  name: string;
}

export interface BlockTimeButtonProps {
  /** The agenda's bookings, to list the ones a new block would overlap. */
  bookings: BlockBooking[];
  /** The day the block starts on, "YYYY-MM-DD" on the business clock. */
  day: string;
  /** The provider selected first (the agenda's filter), when one is set. */
  defaultProviderId: string;
  orgSlug: string;
  /** Active providers only: a retired person cannot take a new block. */
  providers: BlockTimeProvider[];
  zone: string;
}

export function BlockTimeButton({
  bookings,
  day,
  defaultProviderId,
  orgSlug,
  providers,
  zone,
}: BlockTimeButtonProps) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<ActionState>(IDLE);
  const router = useRouter();

  const saved = useCallback(() => {
    setOpen(false);
    setNotice({ status: "success", message: SAVED_NOTICE });
    router.refresh();
  }, [router]);

  // Opening the dialog again clears the last notice, so it never hangs around.
  const change = useCallback((next: boolean) => {
    if (next) {
      setNotice(IDLE);
    }
    setOpen(next);
  }, []);

  return (
    <div className="space-y-2">
      <Dialog onOpenChange={change} open={open}>
        <DialogTrigger
          render={<Button className={TARGET} size="touch" variant="outline" />}
        >
          Block this time
        </DialogTrigger>
        <DialogContent>
          <BlockTimeForm
            bookings={bookings}
            day={day}
            defaultProviderId={defaultProviderId}
            onSaved={saved}
            orgSlug={orgSlug}
            providers={providers}
            zone={zone}
          />
        </DialogContent>
      </Dialog>
      <SettingsResult pending={false} state={notice} />
    </div>
  );
}

/** The form inside the dialog. Closing the dialog unmounts it, so each opening starts clean. */
function BlockTimeForm({
  bookings,
  day,
  defaultProviderId,
  onSaved,
  orgSlug,
  providers,
  zone,
}: {
  bookings: BlockBooking[];
  day: string;
  defaultProviderId: string;
  onSaved: () => void;
  orgSlug: string;
  providers: BlockTimeProvider[];
  zone: string;
}) {
  const [state, formAction, pending] = useActionState<TimeOffState, FormData>(
    saveTimeOffAction.bind(null, orgSlug),
    IDLE
  );
  const [providerId, setProviderId] = useState(defaultProviderId);
  const [startsAt, setStartsAt] = useState(`${day}T${DEFAULT_START}`);
  const [endsAt, setEndsAt] = useState(`${day}T${DEFAULT_END}`);
  const fields: TimeOffFieldErrors =
    state.status === "error" ? (state.fields ?? {}) : {};
  const overlaps = overlappingBookings(
    bookings,
    providerId,
    startsAt,
    endsAt,
    zone
  );
  const ids = useId();

  useEffect(() => {
    if (state.status === "success") {
      onSaved();
    }
  }, [state, onSaved]);

  return (
    <form className="grid gap-4" onSubmit={keepValuesOnSubmit(formAction)}>
      <DialogHeader>
        <DialogTitle>Block this time</DialogTitle>
        <DialogDescription>
          Customers cannot book a blocked time. Existing bookings in this time
          stay where they are: move or cancel them by hand. Only bookings shown
          on this agenda page are checked below, so look at other days too.
          Dates are on the business clock ({zone}).
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-1">
        <Label className="font-medium" htmlFor={`${ids}-provider`}>
          Person
        </Label>
        <NativeSelect
          className="w-full [&_select]:h-11 [&_select]:text-base md:[&_select]:text-sm"
          id={`${ids}-provider`}
          name="providerId"
          onChange={(event) => setProviderId(event.target.value)}
          required
          value={providerId}
        >
          {providers.map((provider) => (
            <NativeSelectOption key={provider.id} value={provider.id}>
              {provider.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <TimeField
        error={fields.startsAt}
        id={`${ids}-starts`}
        label="Starts"
        name="startsAt"
        onChange={setStartsAt}
        value={startsAt}
      />
      <TimeField
        error={fields.endsAt}
        id={`${ids}-ends`}
        label="Ends"
        name="endsAt"
        onChange={setEndsAt}
        value={endsAt}
      />
      {overlaps.length > 0 ? (
        <OverlapList bookings={overlaps} zone={zone} />
      ) : null}
      <div className="space-y-1">
        <Label className="font-medium" htmlFor={`${ids}-reason`}>
          Reason (optional)
        </Label>
        <Input
          aria-describedby={fields.reason ? `${ids}-reason-error` : undefined}
          aria-invalid={fields.reason ? true : undefined}
          className={INPUT}
          id={`${ids}-reason`}
          maxLength={REASON_MAX_CHARS}
          name="reason"
          placeholder="For example: walk-in or private call"
        />
        {fields.reason ? (
          <p
            className="text-destructive text-sm font-medium"
            id={`${ids}-reason-error`}
          >
            {fields.reason}
          </p>
        ) : null}
      </div>
      <SettingsResult pending={pending} state={state} />
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button
          className={`${TARGET} w-full sm:w-auto`}
          disabled={pending}
          size="touch"
          type="submit"
        >
          {pending ? "Blocking..." : "Block time"}
        </Button>
      </div>
    </form>
  );
}

/** The bookings the typed time overlaps. They are not changed; the owner handles them. */
function OverlapList({
  bookings,
  zone,
}: {
  bookings: BlockBooking[];
  zone: string;
}) {
  return (
    <section
      aria-labelledby="block-overlap-heading"
      className="border-border space-y-2 rounded-lg border p-3"
    >
      <h3 className="font-medium" id="block-overlap-heading">
        Bookings in this time ({bookings.length})
      </h3>
      <p className="text-muted-foreground text-sm">
        They stay as they are. Move or cancel them by hand.
      </p>
      <ul className="space-y-1 text-sm">
        {bookings.map((booking) => (
          <li key={booking.id}>
            {booking.customer_name}, {booking.service_name},{" "}
            {formatTime(booking.starts_at, zone)} to{" "}
            {formatTime(booking.ends_at, zone)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function TimeField({
  error,
  id,
  label,
  name,
  onChange,
  value,
}: {
  error: string | undefined;
  id: string;
  label: string;
  name: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="space-y-1">
      <Label className="font-medium" htmlFor={id}>
        {label}
      </Label>
      <Input
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        className={INPUT}
        id={id}
        name={name}
        onChange={(event) => onChange(event.target.value)}
        required
        type="datetime-local"
        value={value}
      />
      {error ? (
        <p className="text-destructive text-sm font-medium" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
