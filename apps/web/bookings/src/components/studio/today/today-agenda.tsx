import { formatTime } from "@barrelsgd/bookings-web/lib/booking-format";
import Link from "next/link";
import { StatusBadge } from "@/components/studio/badges";
import { CARD, CARD_LINK, FOCUS } from "@/components/studio/studio-ui";
import type { TodayEntry } from "@/lib/studio-today";
import { bookingHref } from "@/lib/studio-view";

/**
 * Today's agenda: bookings in time order, each opening its detail page. Free
 * time is not shown (the API has no staff-callable free-time read).
 */
export function TodayAgenda({
  entries,
  incomplete = false,
  orgSlug,
  timezone,
}: Readonly<{
  entries: TodayEntry[];
  /** The read was cut off, so the list may be missing bookings. */
  incomplete?: boolean;
  orgSlug: string;
  timezone: string;
}>) {
  return (
    <section
      aria-labelledby="today-agenda-title"
      className={`${CARD} space-y-3`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold" id="today-agenda-title">
          Agenda
        </h2>
        <Link
          className={CARD_LINK}
          href={{ pathname: `/studio/${orgSlug}/agenda` }}
        >
          Full agenda
        </Link>
      </div>
      {incomplete ? (
        <p className="text-foreground/80 text-sm" role="status">
          This list may be missing bookings. Open the full agenda to see them
          all.
        </p>
      ) : null}
      {entries.length === 0 ? (
        <p className="text-foreground/80">Nothing booked today.</p>
      ) : (
        <ol className="space-y-2">
          {entries.map(({ booking, providerName }) => (
            <li key={booking.id}>
              <div className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
                <div className="w-20 shrink-0 text-sm whitespace-nowrap tabular-nums">
                  <p className="font-semibold">
                    {formatTime(booking.starts_at, timezone)}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {formatTime(booking.ends_at, timezone)}
                  </p>
                </div>
                <Link
                  className={`${FOCUS} min-h-11 min-w-0 flex-1 rounded-md`}
                  href={{ pathname: bookingHref(orgSlug, booking) }}
                >
                  <span className="block truncate text-sm font-medium">
                    {`${booking.customer_name} · ${booking.service_name}`}
                  </span>
                  {providerName ? (
                    <span className="text-muted-foreground block text-xs">
                      {`with ${providerName}`}
                    </span>
                  ) : null}
                </Link>
                <StatusBadge
                  kind={booking.payment_kind}
                  status={booking.status}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
