"use client";

import type {
  BookingClaimable,
  BookingClaimOutcome,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState, useState, useSyncExternalStore } from "react";
import { errorBoxClass, noticeBoxClass } from "@/components/form-styles";
import { clockRange } from "@/lib/booking-days";
import { bookingStatusLabel } from "@/lib/booking-status";
import type { ClaimState } from "@/lib/claim-bookings";
import {
  ALL_FIELD,
  BOOKING_FIELD,
  CLAIM_IDLE,
  INTENT_ALL,
  INTENT_FIELD,
  MAX_CLAIM,
  outcomeWords,
} from "@/lib/claim-bookings";
import { claimBookingsAction } from "./actions";

const subscribe = () => () => undefined;
const BEFORE_LOAD = "";
const viewerZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/**
 * Settled rows accumulate across submits: a later answer, or an error, must
 * never bring a claimed, held or refused row back.
 */
function useSettled(
  state: ClaimState
): ReadonlyMap<string, BookingClaimOutcome> {
  const [settled, setSettled] = useState<
    ReadonlyMap<string, BookingClaimOutcome>
  >(new Map());
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.status === "done") {
      const next = new Map(settled);
      for (const row of state.results) {
        if (!next.has(row.bookingId)) next.set(row.bookingId, row.outcome);
      }
      setSettled(next);
    }
  }
  return settled;
}

function summaryText(
  outcomes: ReadonlyMap<string, BookingClaimOutcome>
): string {
  const claimed = [...outcomes.values()].filter(
    (outcome) => outcome === "claimed"
  ).length;
  if (claimed === 0) return "Nothing was added to My bookings.";
  return `Done. ${claimed} ${claimed === 1 ? "booking was" : "bookings were"} added to My bookings.`;
}

interface ClaimFormProps {
  readonly bookings: readonly BookingClaimable[];
  /** The API's full count; above `bookings.length` the list was cut short. */
  readonly total: number;
  /** Where an unverified person goes to confirm their email address. */
  readonly verifyEmailUrl: string;
}

/**
 * Every claimable booking, ticked by default: "Claim selected" sends the ticked
 * rows, "Claim all" sends every row not yet settled. After an answer, rows that
 * were claimed, already held or refused are unticked and disabled, so pressing
 * a button again never sends them twice. The answer is shown per booking in
 * plain words; a refusal is always the same sentence, with no reason.
 */
export function ClaimForm({ bookings, total, verifyEmailUrl }: ClaimFormProps) {
  const [state, formAction, pending] = useActionState(
    claimBookingsAction,
    CLAIM_IDLE
  );
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const loaded = useSyncExternalStore(subscribe, viewerZone, () => BEFORE_LOAD);
  const outcomes = useSettled(state);
  const remaining = bookings.filter((booking) => !outcomes.has(booking.id));
  const summary = summaryText(outcomes);

  const toggle = (id: string, checked: boolean) =>
    setUnticked((previous) => {
      const next = new Set(previous);
      if (checked) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <form action={formAction} className="space-y-4">
      {state.status === "error" ? (
        <div className={errorBoxClass} role="alert">
          <p>{state.message}</p>
          {state.kind === "unverified" ? (
            <a className="font-medium underline" href={verifyEmailUrl}>
              Verify your email address
            </a>
          ) : null}
          {state.kind === "sign_in" && state.signInUrl ? (
            <a className="font-medium underline" href={state.signInUrl}>
              Sign in again
            </a>
          ) : null}
        </div>
      ) : null}
      {outcomes.size > 0 ? (
        <div className={noticeBoxClass} role="status">
          {summary}
        </div>
      ) : null}
      {total > bookings.length ? (
        <p className="text-muted-foreground text-sm">
          {`Showing the first ${MAX_CLAIM}. Claim these, then come back for the rest.`}
        </p>
      ) : null}
      {remaining.map((booking) => (
        <input
          key={booking.id}
          name={ALL_FIELD}
          type="hidden"
          value={booking.id}
        />
      ))}
      <ul className="divide-y rounded-md border">
        {bookings.map((booking) => {
          const outcome = outcomes.get(booking.id);
          const inputId = `claim-${booking.id}`;
          return (
            <li className="min-w-0" key={booking.id}>
              <label
                className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 p-4"
                htmlFor={outcome ? undefined : inputId}
              >
                {outcome ? (
                  <span aria-hidden="true" className="mt-1 size-5 shrink-0" />
                ) : (
                  <input
                    className="accent-primary mt-1 size-5 shrink-0"
                    defaultChecked={!unticked.has(booking.id)}
                    id={inputId}
                    name={BOOKING_FIELD}
                    onChange={(event) =>
                      toggle(booking.id, event.target.checked)
                    }
                    type="checkbox"
                    value={booking.id}
                  />
                )}
                <span className="min-w-0 space-y-1">
                  <span className="block font-semibold break-words">
                    {booking.service_name}
                  </span>
                  <span className="text-muted-foreground block text-sm break-words">
                    with {booking.business_name}
                  </span>
                  <span className="block text-sm">
                    <time dateTime={booking.starts_at}>
                      {clockRange(
                        booking.starts_at,
                        booking.ends_at,
                        loaded || "UTC",
                        loaded === BEFORE_LOAD
                      )}
                    </time>
                  </span>
                  <span className="block text-sm">
                    {bookingStatusLabel(booking.status)}
                  </span>
                </span>
              </label>
              {outcome ? (
                <p className="px-4 pb-4 pl-12 text-sm font-medium">
                  {outcomeWords(outcome)}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-3">
        <Button
          className="min-h-11 px-5"
          disabled={pending || remaining.length === 0}
          type="submit"
          variant="default"
        >
          {pending ? "Claiming…" : "Claim selected"}
        </Button>
        <Button
          className="min-h-11 px-5"
          disabled={pending || remaining.length === 0}
          name={INTENT_FIELD}
          type="submit"
          value={INTENT_ALL}
          variant="outline"
        >
          Claim all
        </Button>
      </div>
    </form>
  );
}
