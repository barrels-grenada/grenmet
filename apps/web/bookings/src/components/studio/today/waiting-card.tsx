import type { BookingAgenda } from "@barrelsgd/api-client";
import {
  formatDay,
  formatTime,
  localDay,
} from "@barrelsgd/bookings-web/lib/booking-format";
import Link from "next/link";
import { StudioAlert } from "@/components/studio/studio-alert";
import { CARD, CARD_LINK, FOCUS } from "@/components/studio/studio-ui";
import { ConfirmInline } from "@/components/studio/today/confirm-inline";
import type { StudioFailure } from "@/lib/studio-errors";
import { bookingHref, DEFAULT_TIMEZONE } from "@/lib/studio-view";

/** More than this many go on the agenda's full list. */
export const WAITING_SHOWN = 5;

type Pending =
  | { ok: true; value: BookingAgenda }
  | { failure: StudioFailure; ok: false };

/**
 * Bookings waiting for the business to confirm, first thing on Today. Each row
 * opens the booking (Decline, which needs a reason, and Change time are
 * there); owners and admins can Confirm in place. With none waiting it says so
 * quietly instead of drawing an alarm.
 */
export function WaitingCard({
  canManage,
  orgSlug,
  pending,
}: Readonly<{ canManage: boolean; orgSlug: string; pending: Pending }>) {
  if (!pending.ok) {
    return (
      <section aria-labelledby="waiting-title" className="space-y-2">
        <h2 className="text-lg font-semibold" id="waiting-title">
          Waiting for you
        </h2>
        <StudioAlert failure={pending.failure} />
      </section>
    );
  }
  const timezone = pending.value.timezone || DEFAULT_TIMEZONE;
  const items = pending.value.days.flatMap((day) => day.bookings);
  const total = pending.value.total;
  if (items.length === 0) {
    return (
      <section aria-labelledby="waiting-title" className={`${CARD} space-y-1`}>
        <h2 className="text-lg font-semibold" id="waiting-title">
          Waiting for you
        </h2>
        <p className="text-foreground/80">Nothing waiting to be confirmed.</p>
      </section>
    );
  }
  const shown = items.slice(0, WAITING_SHOWN);
  return (
    <section
      aria-labelledby="waiting-title"
      className="border-warning bg-warning/10 text-foreground space-y-3 rounded-xl border p-4 sm:p-6"
    >
      <h2 className="text-lg font-semibold" id="waiting-title">
        {total === 1
          ? "1 booking waiting for you"
          : `${total} bookings waiting for you`}
      </h2>
      <ul className="divide-border divide-y">
        {shown.map((booking) => (
          <li
            className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2"
            key={booking.id}
          >
            <Link
              className={`${FOCUS} -mx-1 min-h-11 min-w-0 flex-1 basis-44 rounded-lg px-1 py-1`}
              href={{ pathname: bookingHref(orgSlug, booking) }}
            >
              <span className="block font-semibold break-words">
                {booking.customer_name}
              </span>
              <span className="text-foreground/80 block text-sm">
                {`${booking.service_name} · ${formatDay(localDay(booking.starts_at, timezone))}, ${formatTime(booking.starts_at, timezone)}`}
              </span>
            </Link>
            {canManage ? (
              <ConfirmInline
                bookingId={booking.id}
                customer={booking.customer_name}
                orgSlug={orgSlug}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {total > shown.length ? (
        <Link
          className={CARD_LINK}
          href={{ pathname: `/studio/${orgSlug}/agenda` }}
        >
          {`See all ${total} on the agenda`}
        </Link>
      ) : null}
    </section>
  );
}
