"use client";

import {
  useActionState,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { recordPaymentAction } from "@/app/(console)/invoices/actions";
import type { PaymentFormState } from "@/lib/invoice-form";
import { initialPaymentState, noticeFor } from "@/lib/invoice-form";

const FIELD = "rounded-md border bg-background px-2.5 py-1.5";
const BUTTON = "rounded-md border px-3 py-1.5 text-sm hover:bg-muted";

/**
 * The manual payment form. The key and the values a failed submit was sent with live
 * in action state, so a retry reuses both and nothing about the payment is put in a
 * URL. A confirmed success redirects with a new `p`, which remounts the form with a
 * new key. "Start a new payment" discards the key on purpose.
 */
export function PaymentForm({
  currency,
  idempotencyKey,
  invoiceId,
  outstandingMinor,
  today,
}: {
  currency: string;
  idempotencyKey: string;
  invoiceId: string;
  outstandingMinor: number;
  today: string;
}) {
  const [session, setSession] = useState({
    focus: false,
    id: 0,
    key: idempotencyKey,
  });
  // `focus` is false when the reset is not a user's "Start a new payment" (a restore).
  const startNew = useCallback(
    (focus: boolean) =>
      setSession((current) => ({
        focus,
        id: current.id + 1,
        key: crypto.randomUUID(),
      })),
    []
  );
  return (
    <PaymentSession
      currency={currency}
      focusFirst={session.focus}
      initialKey={session.key}
      invoiceId={invoiceId}
      key={session.id}
      onStartNew={startNew}
      outstandingMinor={outstandingMinor}
      today={today}
    />
  );
}

function PaymentSession({
  currency,
  focusFirst,
  initialKey,
  invoiceId,
  onStartNew,
  outstandingMinor,
  today,
}: {
  currency: string;
  focusFirst: boolean;
  initialKey: string;
  invoiceId: string;
  onStartNew: (focus: boolean) => void;
  outstandingMinor: number;
  today: string;
}) {
  const [state, action, pending] = useActionState<PaymentFormState, FormData>(
    recordPaymentAction,
    initialPaymentState(initialKey, outstandingMinor, today)
  );
  const alertRef = useRef<HTMLParagraphElement>(null);
  const methodRef = useRef<HTMLSelectElement>(null);
  const notice = noticeFor(state.notice);
  // A submit in flight counts too: a restore then must not reset the key it is using.
  const outcomePending =
    pending || (Boolean(state.notice) && state.notice !== "paid");

  // Focus the outcome after each submit so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (state.attempt > 0) alertRef.current?.focus();
  }, [state.attempt]);

  // After "Start a new payment" the focus moves to the first field.
  useEffect(() => {
    if (focusFirst) methodRef.current?.focus();
  }, [focusFirst]);

  // A page restored from the back/forward cache keeps the view it was saved from, which
  // can hold a key already used. Reset it, but only when no outcome is pending: after an
  // unknown or failed submit the key must stay, or a committed payment is recorded twice.
  // A restore never moves focus.
  useEffect(() => {
    function restored(event: PageTransitionEvent) {
      if (event.persisted && !outcomePending) onStartNew(false);
    }
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [outcomePending, onStartNew]);

  return (
    <div className="grid max-w-md gap-3">
      <form action={action} className="grid gap-3">
        <input name="invoice_id" type="hidden" value={invoiceId} />
        <input name="idempotency_key" type="hidden" value={state.key} />
        <label className="grid gap-1 text-sm">
          Method
          {/* Keyed on the attempt: React resets the form after the action, and an
              uncontrolled select would fall back to its first default, so a
              corrected retry could send the wrong method. A fresh select per
              attempt starts from the method that was sent. */}
          <select
            className={FIELD}
            defaultValue={state.values.method}
            key={`method-${state.attempt}`}
            name="method"
            ref={methodRef}
          >
            <option value="bank_transfer">Bank transfer</option>
            <option value="cash">Cash</option>
            <option value="cheque">Cheque</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Amount ({currency})
          <input
            className={FIELD}
            defaultValue={state.values.amount}
            inputMode="decimal"
            name="amount"
            required
            type="text"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Date received
          <input
            className={FIELD}
            defaultValue={state.values.paid_date}
            max={today}
            name="paid_date"
            required
            type="date"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Reference (optional)
          <input
            className={FIELD}
            defaultValue={state.values.reference}
            maxLength={200}
            name="reference"
            type="text"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button className={BUTTON} disabled={pending} type="submit">
            Record payment
          </button>
          {/* Disabled while a submit or retry is pending: the old request may still
              commit under the current key, and a new key must not be minted until then. */}
          {notice ? (
            <button
              className={BUTTON}
              disabled={pending}
              onClick={() => onStartNew(true)}
              type="button"
            >
              Start a new payment
            </button>
          ) : null}
        </div>
      </form>
      {/* Outside the form and always mounted, so the outcome is announced in place. */}
      <p
        aria-live="assertive"
        className="text-sm"
        ref={alertRef}
        role="alert"
        tabIndex={-1}
      >
        {notice?.text ?? ""}
      </p>
    </div>
  );
}
