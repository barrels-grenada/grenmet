// The Studio "Today" dashboard: pure mapping from API reads to what the page
// draws (agenda rows, the week's numbers). No I/O, so the rules
// are testable alone. Only what the API returned is shown; free time is not
// worked out here (see `todayEntries`).

import type { BookingAgendaItem, BookingStatus } from "@barrelsgd/api-client";
import { addDays, localDay } from "@barrelsgd/bookings-web/lib/booking-format";
import { weekStart } from "@/lib/studio-view";

/** Statuses that hold the person's time. A cancelled booking frees it. */
export function holdsTime(status: BookingStatus): boolean {
  return status !== "cancelled";
}

export interface TodayEntry {
  booking: BookingAgendaItem;
  providerName?: string;
}

/**
 * Today's rows: every booking that holds time, earliest first. Free time is
 * not worked out here: the API's slot rules (closures, external calendars,
 * buffers, service lengths) are not repeated in the web app, and no
 * staff-callable endpoint gives today's free time, so none is shown.
 */
export function todayEntries({
  bookings,
  providerNames,
}: {
  bookings: BookingAgendaItem[];
  providerNames: Map<string, string>;
}): TodayEntry[] {
  return bookings
    .filter((booking) => holdsTime(booking.status))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
    .map((booking) => {
      const providerName = providerNames.get(booking.provider_id);
      return { booking, ...(providerName ? { providerName } : {}) };
    });
}

/** "6 bookings" for the page's description. */
export function todaySummary(entries: TodayEntry[]): string {
  const count = entries.length;
  if (count === 0) {
    return "No bookings";
  }
  return `${count} ${count === 1 ? "booking" : "bookings"}`;
}

export interface WeekNumbers {
  /** Bookings still to come this week (waiting, awaiting deposit or confirmed). */
  comingUp: number;
  /** "Up 6 on last week"; null when last week could not be read in full. */
  comparison: string | null;
  noShows: number;
  total: number;
}

/**
 * The week's numbers (Monday to Sunday on the business's clock) from one read
 * that covers last week and this week. Cancelled bookings are not counted.
 * `truncated` (the read was cut off) leaves out the comparison rather than
 * comparing partial counts.
 */
export function weekNumbers({
  bookings,
  now,
  today,
  truncated,
  zone,
}: {
  bookings: BookingAgendaItem[];
  now: Date;
  today: string;
  truncated: boolean;
  zone: string;
}): WeekNumbers {
  const from = weekStart(today);
  const to = addDays(from, 6);
  const lastFrom = addDays(from, -7);
  const counted = bookings.filter((booking) => holdsTime(booking.status));
  const dayOf = (booking: BookingAgendaItem) =>
    localDay(booking.starts_at, zone);
  const thisWeek = counted.filter((booking) => {
    const day = dayOf(booking);
    return day >= from && day <= to;
  });
  const last = counted.filter((booking) => {
    const day = dayOf(booking);
    return day >= lastFrom && day < from;
  }).length;
  return {
    total: thisWeek.length,
    noShows: thisWeek.filter((booking) => booking.status === "no_show").length,
    comingUp: thisWeek.filter(
      (booking) =>
        booking.status !== "completed" &&
        booking.status !== "no_show" &&
        Date.parse(booking.ends_at) > now.getTime()
    ).length,
    comparison: truncated ? null : compareWeeks(thisWeek.length, last),
  };
}

function compareWeeks(total: number, last: number): string {
  const diff = total - last;
  if (diff === 0) {
    return "Same as last week";
  }
  return `${diff > 0 ? "Up" : "Down"} ${Math.abs(diff)} on last week`;
}

/** The window the week read must cover: last Monday to this Sunday. */
export function weekWindow(today: string): { from: string; to: string } {
  const from = weekStart(today);
  return { from: addDays(from, -7), to: addDays(from, 6) };
}
