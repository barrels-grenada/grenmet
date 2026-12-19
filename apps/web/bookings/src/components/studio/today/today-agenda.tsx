import { formatTime } from "@barrelsgd/bookings-web/lib/booking-format";
import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import { StatusBadge } from "@/components/studio/badges";
import { CARD, CARD_LINK, FOCUS } from "@/components/studio/studio-ui";
import type { TodayEntry } from "@/lib/studio-today";
import { bookingHref } from "@/lib/studio-view";

/**
 * Today's agenda: bookings in time order with the free slots shown between
 * them as dashed rows, so a gap is seen and not only the bookings. Each
 * booking opens its detail page. A free slot says "Free" in words.
 */
export function TodayAgenda({
  entries,
  orgSlug,
  timezone,
}: Readonly<{ entries: TodayEntry[]; orgSlug: string; timezone: string }>) {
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
      {entries.length === 0 ? (
        <p className="text-foreground/80">Nothing booked today.</p>
      ) : (
        <ol className="space-y-2">
          {entries.map((entry) => {
            const key =
              entry.kind === "booking"
                ? `b-${entry.booking.id}`
                : `f-${entry.slot.providerId}-${entry.slot.startsAt}`;
            const starts =
              entry.kind === "booking"
                ? entry.booking.starts_at
                : entry.slot.startsAt;
            const ends =
              entry.kind === "booking"
                ? entry.booking.ends_at
                : entry.slot.endsAt;
            return (
              <li key={key}>
                <div
                  className={cn(
                    "flex items-center gap-3 rounded-lg border px-3 py-2.5",
                    entry.kind === "free" && "border-dashed"
                  )}
                >
                  <div className="w-20 shrink-0 text-sm whitespace-nowrap tabular-nums">
                    <p className="font-semibold">
                      {formatTime(starts, timezone)}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {formatTime(ends, timezone)}
                    </p>
                  </div>
                  {entry.kind === "booking" ? (
                    <>
                      <Link
                        className={`${FOCUS} min-h-11 min-w-0 flex-1 rounded-md`}
                        href={{
                          pathname: bookingHref(orgSlug, entry.booking),
                        }}
                      >
                        <span className="block truncate text-sm font-medium">
                          {`${entry.booking.customer_name} · ${entry.booking.service_name}`}
                        </span>
                        {entry.providerName ? (
                          <span className="text-muted-foreground block text-xs">
                            {`with ${entry.providerName}`}
                          </span>
                        ) : null}
                      </Link>
                      <StatusBadge
                        kind={entry.booking.payment_kind}
                        status={entry.booking.status}
                      />
                    </>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">Free slot</p>
                        <p className="text-muted-foreground text-xs">
                          {`with ${entry.slot.providerName}`}
                        </p>
                      </div>
                      <span className="text-muted-foreground text-xs font-medium">
                        Free
                      </span>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
