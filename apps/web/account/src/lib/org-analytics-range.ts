/** The day ranges the organisation dashboard offers (ADR-0075, #3997). */

export const RANGE_DAYS = [7, 30, 90] as const;
export type RangeDays = (typeof RANGE_DAYS)[number];
export const DEFAULT_DAYS: RangeDays = 30;

/** Anything that is not an offered range falls back to the default. */
export function parseDays(value: string | string[] | undefined): RangeDays {
  const text = Array.isArray(value) ? value[0] : value;
  const days = Number(text);
  return RANGE_DAYS.find((option) => option === days) ?? DEFAULT_DAYS;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The first and last day (UTC, inclusive) of the last `days` days up to today.
 * The API counts days in UTC, so the dashboard asks in UTC.
 */
export function rangeFor(
  days: RangeDays,
  now: Date
): { start: string; end: string } {
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const start = new Date(end.getTime() - (days - 1) * 86_400_000);
  return { end: isoDay(end), start: isoDay(start) };
}

const LABELS: Record<string, string> = {
  booking_cancelled: "Bookings cancelled",
  booking_completed: "Bookings completed",
  booking_confirmed: "Bookings confirmed",
  booking_created: "Bookings made",
  booking_no_show: "No-shows",
  booking_pending_payment: "Bookings waiting for payment",
  booking_rescheduled: "Bookings rescheduled",
};

/** A plain-words name for an event; unknown names are shown as they are. */
export function eventLabel(event: string): string {
  return LABELS[event] ?? event.replaceAll("_", " ");
}
