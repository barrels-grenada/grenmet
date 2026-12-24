"use client";

import type { BookingPublicDetail } from "@barrelsgd/api-client";
import { useState } from "react";
import type { Outcome } from "../lib/booking-errors";
import { tellsToContact } from "../lib/booking-errors";
import {
  businessDepositAwaitsAcceptance,
  businessDepositWhileOpen,
  lateFeeWhileActive,
} from "../lib/booking-extras";
import {
  formatDateTime,
  formatHours,
  formatPrice,
  rebookInterval,
} from "../lib/booking-format";
import {
  acceptedAwaitingPayment,
  awaitsAcceptance,
  payLaterLine,
  paymentReceivedHeld,
} from "../lib/booking-payment";
import type { BookingRulesInput } from "../lib/booking-policy";
import { holdEndsLine } from "../lib/booking-policy";
import type { ManageBookingActions, SlotList } from "../lib/booking-types";
import { contactEnding } from "../lib/business-contact";
import { BookedAddOns } from "./add-on-step";
import { BookedExtras } from "./booking-extras";
import { BookingRules } from "./booking-policy-text";
import { ContactLinks } from "./business-contact";

import { PaymentStatus } from "./payment-status";
import { SlotPicker } from "./slot-picker";

export interface ManageBookingProps {
  /** Server calls for cancel, reschedule and slots, passed in by the host app. */
  actions: ManageBookingActions;
  /** The booking, with the business's own contact options (`contact`). */
  booking: BookingPublicDetail;
  /** Where the "Add to calendar" link goes (the host serves the .ics file). */
  calendarHref: string;
  token: string;
}

const NETWORK_MESSAGE =
  "We couldn't reach the booking service. Please try again.";

const STATUS_TEXT: Record<string, string> = {
  pending: "Waiting for the studio to confirm",
  pending_payment: "Waiting for payment",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  completed: "Completed",
  no_show: "Missed",
};

const ACTIVE = new Set(["pending", "pending_payment", "confirmed"]);
/** The most a customer can write as a reason; the API refuses more. */
const REASON_MAX = 300;

const CANCELLED_NOTICE =
  "Your booking is cancelled. We have emailed you a confirmation and told the business.";

/** The rules line's inputs: the booking's own snapshot of what was set when it was made. */
function manageRules(booking: BookingPublicDetail): BookingRulesInput {
  return {
    bookingStatus: booking.status,
    businessDepositMinor: businessDepositWhileOpen(booking),
    businessName: booking.business_name,
    currency: booking.currency,
    cutoffHours: booking.cancel_cutoff_hours,
    dueMinor: booking.deposit_minor,
    nonRefundable: booking.deposit_non_refundable === true,
    // A deposit paid to the business is likewise asked for only once it accepts.
    payAfterAcceptance:
      booking.pay_after_acceptance === true ||
      businessDepositAwaitsAcceptance(booking),
    priceMinor: booking.price_minor,
  };
}

/** The words beside the service name: the booking's state, as the customer sees it. */
function statusText(booking: BookingPublicDetail): string {
  if (paymentReceivedHeld(booking.status, booking.payment)) {
    return "Payment received, confirming your booking";
  }
  if (acceptedAwaitingPayment(booking)) {
    return "Accepted, waiting for your payment";
  }
  return STATUS_TEXT[booking.status] ?? booking.status;
}

/**
 * The money side of the booking: nothing to pay while a request waits for the
 * business, then what to pay and by when once it accepted, else what was paid.
 */
function BookingPayment({ booking }: { booking: BookingPublicDetail }) {
  return (
    <>
      {awaitsAcceptance(booking) && (
        <section
          aria-labelledby={`pay-later-${booking.id}`}
          className="notice payment payment-later"
        >
          <h3 id={`pay-later-${booking.id}`}>Payment</h3>
          <p>
            {payLaterLine(
              booking.deposit_minor,
              booking.currency,
              booking.business_name ?? ""
            )}
          </p>
        </section>
      )}
      {booking.payment && (
        <PaymentStatus
          acceptedBy={
            acceptedAwaitingPayment(booking)
              ? (booking.business_name ?? "")
              : undefined
          }
          bookingId={booking.id}
          payment={booking.payment}
        />
      )}
      {booking.status === "pending_payment" && booking.hold_ends_at ? (
        <p>
          {holdEndsLine(
            booking.hold_ends_at,
            booking.timezone,
            booking.hold_minutes,
            acceptedAwaitingPayment(booking)
          )}
        </p>
      ) : null}
    </>
  );
}

/**
 * Change time and Cancel booking. A request the business accepted cannot be
 * moved until it is paid (the API refuses it); cancelling stays open.
 */
function ViewActions({
  canChangeTime,
  onStart,
}: {
  canChangeTime: boolean;
  onStart: (mode: "reschedule" | "confirm-cancel") => void;
}) {
  return (
    <div className="actions">
      {canChangeTime ? (
        <button
          className="btn btn-solid"
          onClick={() => onStart("reschedule")}
          type="button"
        >
          Change time
        </button>
      ) : (
        <p className="muted">Pay first, then you can change the time.</p>
      )}
      <button
        className="btn"
        onClick={() => onStart("confirm-cancel")}
        type="button"
      >
        Cancel booking
      </button>
    </div>
  );
}

type Mode = "view" | "reschedule" | "confirm-cancel";

/**
 * The reminder to book again the customer asked for, in days, while it can
 * still be sent: a cancelled or missed visit gets none.
 */
function rebookReminderDays(booking: BookingPublicDetail): number | null {
  const days = booking.rebook_reminder_days ?? null;
  if (booking.status === "cancelled" || booking.status === "no_show") {
    return null;
  }
  return days;
}

function RebookLine({
  busy,
  days,
  onStop,
}: {
  busy: boolean;
  days: number | null;
  onStop?: () => void;
}) {
  if (days === null) {
    return null;
  }
  return (
    <div>
      <dt>Reminder</dt>
      <dd>
        We will email you about {rebookInterval(days)} after your visit, so you
        can book again.{" "}
        {onStop ? (
          <button
            className="link-button"
            disabled={busy}
            onClick={onStop}
            type="button"
          >
            Stop the reminder
          </button>
        ) : null}
      </dd>
    </div>
  );
}

const REMINDER_STOPPED = "Done. We will not send you a reminder to book again.";

export function ManageBooking({
  actions,
  booking: initial,
  calendarHref,
  token,
}: ManageBookingProps) {
  const [booking, setBooking] = useState(initial);
  const [mode, setMode] = useState<Mode>("view");
  const [pick, setPick] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const active = ACTIVE.has(booking.status);
  const editable = active && booking.can_cancel;

  const run = async (
    work: () => Promise<Outcome<BookingPublicDetail>>,
    onDone: string
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const outcome = await work();
      if (outcome.ok) {
        setBooking(outcome.data);
        setMode("view");
        setPick(null);
        setReason("");
        setNotice(onDone);
        return;
      }
      setError(outcome.message);
      if (outcome.code === "slot_taken") {
        setPick(null);
        setReloadKey((n) => n + 1);
      }
      if (outcome.code === "cutoff") {
        setBooking((current) => ({ ...current, can_cancel: false }));
        setMode("view");
      }
    } catch {
      setError(NETWORK_MESSAGE);
    } finally {
      setBusy(false);
    }
  };

  const load = (firstDay: string): Promise<Outcome<SlotList>> =>
    actions.loadSlots(token, firstDay);

  const stop = actions.stopRebookReminder;
  const stopReminder = stop
    ? () => run(() => stop(token), REMINDER_STOPPED)
    : undefined;

  return (
    <article className="manage">
      <h2>
        {booking.service_name}{" "}
        <span className={`status status-${booking.status}`}>
          {statusText(booking)}
        </span>
      </h2>
      <dl className="summary">
        <div>
          <dt>When</dt>
          <dd>{formatDateTime(booking.starts_at, booking.timezone)}</dd>
        </div>
        <div>
          <dt>With</dt>
          <dd>{booking.provider_name}</dd>
        </div>
        {booking.reference ? (
          <div>
            <dt>Reference</dt>
            <dd>{booking.reference}</dd>
          </div>
        ) : null}
        <div>
          <dt>Name</dt>
          <dd>{booking.customer_name}</dd>
        </div>
        <BookedAddOns currency={booking.currency} lines={booking.add_ons} />
        <div>
          <dt>{booking.add_ons?.length ? "Total" : "Price"}</dt>
          <dd>
            {formatPrice(
              booking.price_minor,
              booking.currency,
              booking.price_varies
            )}
          </dd>
        </div>
        <RebookLine
          busy={busy}
          days={rebookReminderDays(booking)}
          onStop={stopReminder}
        />
      </dl>
      <BookingPayment booking={booking} />
      <BookedExtras
        booking={booking}
        currency={booking.currency}
        withNewClients={active}
      />
      <BookingRules
        lateFee={lateFeeWhileActive(booking)}
        policy={booking.booking_policy}
        rules={manageRules(booking)}
        showRules={editable}
      />

      {notice && (
        <p className="notice notice-ok" role="status">
          {notice}
        </p>
      )}
      {error && (
        <div className="notice notice-error" role="alert">
          <p>{error}</p>
          {tellsToContact(error) && <ContactLinks contact={booking.contact} />}
        </div>
      )}

      {active && !booking.can_cancel && (
        <div className="notice">
          <p>
            Changes close {formatHours(booking.cancel_cutoff_hours)} before your
            appointment. To change or cancel now, please contact{" "}
            {booking.business_name?.trim() || "the business"}
            {contactEnding(booking.contact)}
          </p>
          <ContactLinks contact={booking.contact} />
        </div>
      )}

      {active && (
        <p>
          <a className="btn" download href={calendarHref}>
            Add to calendar
          </a>
        </p>
      )}

      {editable && mode === "view" && (
        <ViewActions
          canChangeTime={!acceptedAwaitingPayment(booking)}
          onStart={(next) => {
            setError(null);
            setNotice(null);
            setMode(next);
          }}
        />
      )}

      {editable && mode === "confirm-cancel" && (
        <fieldset className="notice confirm">
          <legend className="sr-only">Confirm cancellation</legend>
          <p>
            <strong>Cancel this booking?</strong> This frees the time for
            someone else. We will email you a confirmation.
          </p>
          <div className="field">
            <label htmlFor="cancel-reason">
              Reason for cancelling (optional)
            </label>
            <textarea
              aria-describedby="cancel-reason-hint"
              disabled={busy}
              id="cancel-reason"
              maxLength={REASON_MAX}
              name="cancel-reason"
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              value={reason}
            />
            <p className="hint" id="cancel-reason-hint">
              The business sees this reason. Leave it blank if you prefer.
            </p>
          </div>
          <div className="actions">
            <button
              className="btn btn-solid"
              disabled={busy}
              onClick={() =>
                run(
                  () => actions.cancel(token, reason.trim() || null),
                  CANCELLED_NOTICE
                )
              }
              type="button"
            >
              {busy ? "Cancelling…" : "Yes, cancel my booking"}
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                setReason("");
                setMode("view");
              }}
              type="button"
            >
              Keep my booking
            </button>
          </div>
        </fieldset>
      )}

      {editable && mode === "reschedule" && (
        <section aria-labelledby="move-title" className="step">
          <h3 id="move-title">Choose a new time</h3>
          <SlotPicker
            load={load}
            onChange={setPick}
            reloadKey={reloadKey}
            timeZone={booking.timezone}
            value={pick}
          />
          <div className="actions">
            <button
              className="btn btn-solid"
              disabled={busy || !pick}
              onClick={() => {
                if (pick) {
                  // run() shows its own failure and frees the button.
                  void run(
                    () => actions.reschedule(token, pick),
                    "Your booking has moved."
                  );
                }
              }}
              type="button"
            >
              {busy ? "Moving…" : "Move my booking"}
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => setMode("view")}
              type="button"
            >
              Never mind
            </button>
          </div>
        </section>
      )}

      {booking.account_invite_url && (
        <section aria-labelledby="manage-invite" className="notice">
          <h2 id="manage-invite">Keep your bookings in one place</h2>
          <p>
            Create a free Barrels account, or sign in with the same email
            address, so your bookings with this business can be listed under My
            bookings.
          </p>
          <p>
            <a className="btn" href={booking.account_invite_url}>
              Create an account or sign in
            </a>
          </p>
        </section>
      )}
    </article>
  );
}
