"use client";

// Booking actions on the detail screen for owners and admins. Which buttons
// show follows the API's legal transitions (`availableActions`); the API
// still decides. Destructive or final steps ask first in an alert dialog, and
// every result is announced (role="status" for success, role="alert" for a
// refusal or a warning) and takes focus, because the button that was pressed
// is usually gone afterwards. Targets are 44 px or more so the phone is as
// usable as the desk.

import type { BookingStatus } from "@barrelsgd/api-client";
import { localDay } from "@barrelsgd/bookings-web/lib/booking-format";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { ReactNode, Ref } from "react";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import {
  cancelBookingAction,
  completeBookingAction,
  confirmBookingAction,
  declineBookingAction,
  noShowBookingAction,
  rescheduleBookingAction,
} from "@/app/studio/[orgSlug]/bookings/[id]/actions";
import { CARD } from "@/components/studio/studio-ui";
import { keepValuesOnSubmit } from "@/lib/keep-values";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import type { PaymentKind } from "@/lib/studio-view";
import { availableActions, localTime, paymentWord } from "@/lib/studio-view";

// The design spec's minimum touch target; the touch size alone is 48 px.
const TARGET = "min-h-11";

export interface BookingActionsProps {
  bookingId: string;
  /** False when there is no address in use: the dialogs then promise no mail. */
  customerGetsMail: boolean;
  /** The booking was made on non-refundable terms (its own, not the profile's). */
  nonRefundable?: boolean;
  orgSlug: string;
  /** Whether the booking asked for a deposit or the full payment (wording). */
  paymentKind?: PaymentKind;
  /**
   * A captured deposit is still held: offer the refund choice on cancel and
   * mention the full refund on decline. False while a deposit is awaited
   * (the API decides) and once nothing is left to refund.
   */
  refundable: boolean;
  /** The booking's start has passed (server clock at render). */
  started: boolean;
  /** The booking's current start (UTC ISO) and the business's IANA timezone. */
  startsAt: string;
  status: BookingStatus;
  timezone: string;
}

const NO_MAIL = "The customer gets no mail, so tell them yourself.";

export function BookingActions({
  bookingId,
  customerGetsMail,
  orgSlug,
  refundable,
  nonRefundable = false,
  paymentKind,
  started,
  startsAt,
  status,
  timezone,
}: BookingActionsProps) {
  const [notice, setNotice] = useState<ActionState>(IDLE);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const keys = availableActions(status, started);
  const released = customerGetsMail
    ? "The customer is emailed your reason and the time is released."
    : `The time is released. ${NO_MAIL}`;

  // The pressed button is often gone after a final action: land on the result.
  useEffect(() => {
    if (notice.status === "success") {
      noticeRef.current?.focus();
    }
  }, [notice]);

  return (
    <section aria-labelledby="actions-title" className={`${CARD} space-y-3`}>
      <h2 className="text-lg font-semibold" id="actions-title">
        Actions
      </h2>
      {keys.length === 0 ? (
        <p className="text-muted-foreground">
          This booking is final, so there is nothing more to do.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {keys.includes("confirm") ? (
            <ConfirmButton
              bookingId={bookingId}
              onResult={setNotice}
              orgSlug={orgSlug}
            />
          ) : null}
          {keys.includes("reschedule") ? (
            <RescheduleDialog
              action={rescheduleBookingAction.bind(null, orgSlug, bookingId)}
              customerGetsMail={customerGetsMail}
              day={localDay(startsAt, timezone)}
              onResult={setNotice}
              time={localTime(startsAt, timezone)}
              timezone={timezone}
            />
          ) : null}
          {keys.includes("complete") ? (
            <FinalDialog
              action={() => completeBookingAction(orgSlug, bookingId)}
              description="The visit happened. This cannot be undone."
              onResult={setNotice}
              submitLabel="Mark completed"
              title="Mark this booking completed?"
            />
          ) : null}
          {keys.includes("no_show") ? (
            <FinalDialog
              action={() => noShowBookingAction(orgSlug, bookingId)}
              description="The customer did not come. This cannot be undone."
              onResult={setNotice}
              submitLabel="Mark no-show"
              title="Mark this booking as a no-show?"
              tone="destructive"
            />
          ) : null}
          {keys.includes("decline") ? (
            <ReasonDialog
              action={declineBookingAction.bind(null, orgSlug, bookingId)}
              description={`${released}${
                refundable
                  ? ` Any ${paymentWord(paymentKind).toLowerCase()} is refunded in full.`
                  : ""
              }`}
              onResult={setNotice}
              submitLabel="Decline request"
              title="Decline this request?"
              triggerLabel="Decline"
            />
          ) : null}
          {keys.includes("cancel") ? (
            <ReasonDialog
              action={cancelBookingAction.bind(null, orgSlug, bookingId)}
              description={released}
              nonRefundable={nonRefundable}
              onResult={setNotice}
              refundByDefault={nonRefundable && status === "confirmed"}
              refundChoice={refundable}
              submitLabel="Cancel booking"
              title="Cancel this booking?"
              triggerLabel="Cancel booking"
              word={paymentWord(paymentKind)}
            />
          ) : null}
        </div>
      )}
      <Notice noticeRef={noticeRef} state={notice} />
    </section>
  );
}

function Notice({
  noticeRef,
  state,
}: {
  noticeRef: Ref<HTMLParagraphElement>;
  state: ActionState;
}) {
  if (state.status === "success") {
    // A warning (the refund failed) must interrupt; plain success is polite.
    return (
      <p
        className={
          state.warning
            ? "border-destructive/40 bg-destructive/10 rounded-lg border p-3 font-medium"
            : "border-border bg-muted rounded-lg border p-3 font-medium"
        }
        ref={noticeRef}
        role={state.warning ? "alert" : "status"}
        tabIndex={-1}
      >
        {state.message}
      </p>
    );
  }
  if (state.status === "error") {
    return <ErrorBox state={state} />;
  }
  return <p className="sr-only" role="status" />;
}

function ErrorBox({
  id,
  state,
}: {
  id?: string;
  state: Extract<ActionState, { status: "error" }>;
}) {
  return (
    <div
      className="border-destructive/40 bg-destructive/10 space-y-1 rounded-lg border p-3"
      id={id}
      role="alert"
    >
      <p className="font-semibold">{state.message}</p>
      <p className="text-muted-foreground">{state.nextStep}</p>
    </div>
  );
}

function ConfirmButton({
  bookingId,
  onResult,
  orgSlug,
}: {
  bookingId: string;
  onResult: (state: ActionState) => void;
  orgSlug: string;
}) {
  const [state, formAction, pending] = useActionState(
    () => confirmBookingAction(orgSlug, bookingId),
    IDLE
  );
  useEffect(() => {
    if (state.status !== "idle") {
      onResult(state);
    }
  }, [state, onResult]);
  return (
    <form action={formAction}>
      <Button className={TARGET} disabled={pending} size="touch" type="submit">
        {pending ? "Confirming..." : "Confirm booking"}
      </Button>
    </form>
  );
}

/** An irreversible step with no fields: ask once, then run. */
function FinalDialog({
  action,
  description,
  onResult,
  submitLabel,
  title,
  tone = "default",
}: {
  action: () => Promise<ActionState>;
  description: string;
  onResult: (state: ActionState) => void;
  submitLabel: string;
  title: string;
  tone?: "default" | "destructive";
}) {
  return (
    <DialogShell
      action={() => action()}
      description={description}
      onResult={onResult}
      submitLabel={submitLabel}
      title={title}
      tone={tone}
      triggerLabel={submitLabel}
    />
  );
}

/** Change the time: the customer is emailed the new one. Staff may pick any future time the provider is free. */
function RescheduleDialog({
  action,
  customerGetsMail,
  day,
  onResult,
  time,
  timezone,
}: {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  customerGetsMail: boolean;
  day: string;
  onResult: (state: ActionState) => void;
  time: string;
  timezone: string;
}) {
  const dateId = useId();
  const timeId = useId();
  const hintId = useId();
  return (
    <DialogShell
      action={action}
      description={`${customerGetsMail ? "The customer is emailed the new time." : NO_MAIL} The provider and service stay the same.`}
      onResult={onResult}
      submitLabel="Move booking"
      title="Change the time of this booking?"
      tone="default"
      triggerLabel="Change time"
    >
      {() => (
        <div className="space-y-3 text-left">
          <div className="space-y-1">
            <Label className="font-medium" htmlFor={dateId}>
              New date
            </Label>
            <Input
              className={TARGET}
              defaultValue={day}
              id={dateId}
              name="date"
              required
              type="date"
            />
          </div>
          <div className="space-y-1">
            <Label className="font-medium" htmlFor={timeId}>
              New start time
            </Label>
            <Input
              aria-describedby={hintId}
              className={TARGET}
              defaultValue={time}
              id={timeId}
              name="time"
              required
              type="time"
            />
            <p className="text-muted-foreground text-sm" id={hintId}>
              On the business's clock ({timezone}). You can pick a time outside
              opening hours; the provider cannot be double-booked.
            </p>
          </div>
        </div>
      )}
    </DialogShell>
  );
}

function refundChoices(word: string) {
  return [
    { value: "policy", label: "Follow the business policy" },
    { value: "refund", label: `Refund the ${word.toLowerCase()}` },
    { value: "keep", label: `Keep the ${word.toLowerCase()}` },
  ] as const;
}

/** Decline or cancel: a required reason, and the deposit choice when one is held. */
function ReasonDialog({
  action,
  description,
  nonRefundable = false,
  onResult,
  refundByDefault = false,
  refundChoice = false,
  submitLabel,
  title,
  triggerLabel,
  word = "Deposit",
}: {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  description: string;
  nonRefundable?: boolean;
  onResult: (state: ActionState) => void;
  refundByDefault?: boolean;
  refundChoice?: boolean;
  submitLabel: string;
  title: string;
  triggerLabel: string;
  word?: string;
}) {
  const reasonId = useId();
  const hintId = useId();
  const policyHintId = useId();
  return (
    <DialogShell
      action={action}
      description={description}
      onResult={onResult}
      submitLabel={submitLabel}
      title={title}
      tone="destructive"
      triggerLabel={triggerLabel}
    >
      {(error) => (
        <div className="space-y-3 text-left">
          <div className="space-y-1">
            <Label className="font-medium" htmlFor={reasonId}>
              Reason (the customer sees this)
            </Label>
            <Textarea
              aria-describedby={hintId}
              aria-invalid={error ? true : undefined}
              id={reasonId}
              maxLength={300}
              name="reason"
              required
              rows={3}
            />
            <p className="text-muted-foreground text-sm" id={hintId}>
              Up to 300 characters.
            </p>
          </div>
          {refundChoice ? (
            <fieldset
              aria-describedby={policyHintId}
              className="space-y-1 border-0 p-0"
            >
              <legend className="text-sm font-medium">{word}</legend>
              {refundChoices(word).map((choice) => (
                <Label
                  className={`${TARGET} items-center gap-3`}
                  key={choice.value}
                >
                  <input
                    className="accent-primary size-5"
                    defaultChecked={
                      choice.value === (refundByDefault ? "refund" : "policy")
                    }
                    name="refundChoice"
                    type="radio"
                    value={choice.value}
                  />
                  {choice.label}
                </Label>
              ))}
              <p className="text-muted-foreground text-sm" id={policyHintId}>
                {nonRefundable
                  ? "This deposit is non-refundable once the booking is confirmed. Refund is selected because you are cancelling; untick it to keep the deposit."
                  : "The business policy refunds if the booking is more than the cancellation cutoff away."}
              </p>
            </fieldset>
          ) : null}
        </div>
      )}
    </DialogShell>
  );
}

/**
 * The trigger and the dialog. Each opening mounts a fresh form (keyed on a
 * counter), so a refusal from last time never greets the next attempt.
 */
function DialogShell({
  action,
  children,
  description,
  onResult,
  submitLabel,
  title,
  tone,
  triggerLabel,
}: {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  children?: (error: boolean) => ReactNode;
  description: string;
  onResult: (state: ActionState) => void;
  submitLabel: string;
  title: string;
  tone: "default" | "destructive";
  triggerLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(0);

  function change(next: boolean) {
    if (next) {
      setOpened((count) => count + 1);
    }
    setOpen(next);
  }

  return (
    <AlertDialog onOpenChange={change} open={open}>
      <AlertDialogTrigger
        render={
          <Button
            className={TARGET}
            size="touch"
            variant={tone === "destructive" ? "destructive" : "outline"}
          />
        }
      >
        {triggerLabel}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <DialogForm
          action={action}
          description={description}
          key={opened}
          onDone={(state) => {
            setOpen(false);
            onResult(state);
          }}
          submitLabel={submitLabel}
          title={title}
          tone={tone}
        >
          {children}
        </DialogForm>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DialogForm({
  action,
  children,
  description,
  onDone,
  submitLabel,
  title,
  tone,
}: {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  children?: (error: boolean) => ReactNode;
  description: string;
  onDone: (state: ActionState) => void;
  submitLabel: string;
  title: string;
  tone: "default" | "destructive";
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);

  useEffect(() => {
    if (state.status === "success") {
      onDone(state);
    }
  }, [state, onDone]);

  return (
    <form className="grid gap-4" onSubmit={keepValuesOnSubmit(formAction)}>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      {children?.(state.status === "error")}
      {state.status === "error" ? <ErrorBox state={state} /> : null}
      <AlertDialogFooter>
        <AlertDialogCancel className={TARGET} size="touch">
          Go back
        </AlertDialogCancel>
        <Button
          className={TARGET}
          disabled={pending}
          size="touch"
          type="submit"
          variant={tone === "destructive" ? "destructive" : "default"}
        >
          {pending ? "Saving..." : submitLabel}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}
