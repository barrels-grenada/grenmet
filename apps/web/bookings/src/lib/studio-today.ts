// The Studio "Today" dashboard: pure mapping from API reads to what the page
// draws (agenda rows with free slots, the week's numbers). No I/O, so the rules
// are testable alone. Free time is worked out from the provider's weekly hours,
// minus bookings and blocked time; it never claims more than the API said.

import type {
  BookingAgendaItem,
  BookingExceptionPublic,
  BookingProviderSettings,
  BookingServicePublic,
  BookingStatus,
} from "@barrelsgd/api-client";
import { addDays, localDay } from "@barrelsgd/bookings-web/lib/booking-format";
import { weekStart, zonedToUtcIso } from "@/lib/studio-view";

const MINUTE_MS = 60_000;
/** A gap that starts "now" is shown from the next quarter hour, never mid-minute. */
const ROUND_TO_MS = 15 * MINUTE_MS;

/** Statuses that hold the person's time. A cancelled booking frees it. */
export function holdsTime(status: BookingStatus): boolean {
  return status !== "cancelled";
}

export interface FreeSlot {
  endsAt: string;
  providerId: string;
  providerName: string;
  startsAt: string;
}

export type TodayEntry =
  | { booking: BookingAgendaItem; kind: "booking"; providerName?: string }
  | { kind: "free"; slot: FreeSlot };

interface Interval {
  end: number;
  start: number;
}

/** Monday is 0, the same as the API's weekday. */
function weekdayOf(day: string): number {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return (new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7;
}

/**
 * The shortest booking a provider can take: the shortest active service they
 * offer (an empty list on the provider means every service). Null when there
 * is no service to book, so no free slot can be promised.
 */
export function shortestServiceMinutes(
  provider: Pick<BookingProviderSettings, "service_ids">,
  services: Pick<BookingServicePublic, "active" | "duration_min" | "id">[]
): number | null {
  const offered = services.filter(
    (service) =>
      service.active &&
      (provider.service_ids.length === 0 ||
        provider.service_ids.includes(service.id))
  );
  if (offered.length === 0) {
    return null;
  }
  return Math.min(...offered.map((service) => service.duration_min));
}

function subtract(free: Interval[], busy: Interval): Interval[] {
  return free.flatMap((gap) => {
    if (busy.end <= gap.start || busy.start >= gap.end) {
      return [gap];
    }
    const parts: Interval[] = [];
    if (busy.start > gap.start) {
      parts.push({ start: gap.start, end: busy.start });
    }
    if (busy.end < gap.end) {
      parts.push({ start: busy.end, end: gap.end });
    }
    return parts;
  });
}

export interface FreeSlotsInput {
  blocks: BookingExceptionPublic[];
  bookings: BookingAgendaItem[];
  day: string;
  now: Date;
  providers: BookingProviderSettings[];
  services: Pick<BookingServicePublic, "active" | "duration_min" | "id">[];
  zone: string;
}

/**
 * Gaps in each active provider's working hours on `day` that are long enough
 * for their shortest service. Booked time and blocked time (`time_off`) are
 * taken out; a day that is today starts at the next quarter hour. Extra hours
 * are not counted as open (conservative: a gap is never invented).
 */
export function freeSlots({
  blocks,
  bookings,
  day,
  now,
  providers,
  services,
  zone,
}: FreeSlotsInput): FreeSlot[] {
  const weekday = weekdayOf(day);
  const isToday = localDay(now, zone) === day;
  const earliest = isToday
    ? Math.ceil(now.getTime() / ROUND_TO_MS) * ROUND_TO_MS
    : Number.NEGATIVE_INFINITY;
  const slots: FreeSlot[] = [];
  for (const provider of providers) {
    if (!provider.active) {
      continue;
    }
    const minimum = shortestServiceMinutes(provider, services);
    if (minimum === null) {
      continue;
    }
    let free: Interval[] = provider.working_hours
      .filter((period) => period.weekday === weekday)
      .map((period) => ({
        start: Math.max(
          Date.parse(zonedToUtcIso(day, period.start_time.slice(0, 5), zone)),
          earliest
        ),
        end: Date.parse(zonedToUtcIso(day, period.end_time.slice(0, 5), zone)),
      }))
      .filter((gap) => gap.end > gap.start);
    const busy: Interval[] = [
      ...bookings
        .filter(
          (booking) =>
            booking.provider_id === provider.id && holdsTime(booking.status)
        )
        .map((booking) => ({
          start: Date.parse(booking.starts_at),
          end: Date.parse(booking.ends_at),
        })),
      ...blocks
        .filter(
          (block) =>
            block.provider_id === provider.id && block.kind === "time_off"
        )
        .map((block) => ({
          start: Date.parse(block.starts_at),
          end: Date.parse(block.ends_at),
        })),
    ];
    for (const interval of busy) {
      free = subtract(free, interval);
    }
    for (const gap of free) {
      if (gap.end - gap.start >= minimum * MINUTE_MS) {
        slots.push({
          providerId: provider.id,
          providerName: provider.name,
          startsAt: new Date(gap.start).toISOString(),
          endsAt: new Date(gap.end).toISOString(),
        });
      }
    }
  }
  return slots;
}

/**
 * Today's rows: every booking that holds time, with the free slots between,
 * earliest first (a booking before a free slot that starts together).
 */
export function todayEntries({
  bookings,
  providerNames,
  slots,
}: {
  bookings: BookingAgendaItem[];
  providerNames: Map<string, string>;
  slots: FreeSlot[];
}): TodayEntry[] {
  const rows: { at: number; entry: TodayEntry }[] = [
    ...bookings
      .filter((booking) => holdsTime(booking.status))
      .map((booking) => {
        const providerName = providerNames.get(booking.provider_id);
        return {
          at: Date.parse(booking.starts_at),
          entry: {
            kind: "booking" as const,
            booking,
            ...(providerName ? { providerName } : {}),
          },
        };
      }),
    ...slots.map((slot) => ({
      at: Date.parse(slot.startsAt),
      entry: { kind: "free" as const, slot },
    })),
  ];
  return rows
    .sort((a, b) => a.at - b.at || (a.entry.kind === "booking" ? -1 : 1))
    .map((row) => row.entry);
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "6 bookings, 1 free slot" for the page's description. */
export function todaySummary(
  entries: TodayEntry[],
  showsFree: boolean
): string {
  const bookings = entries.filter((entry) => entry.kind === "booking").length;
  const free = entries.length - bookings;
  const booked = bookings === 0 ? "No bookings" : plural(bookings, "booking");
  return showsFree ? `${booked}, ${plural(free, "free slot")}` : booked;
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
