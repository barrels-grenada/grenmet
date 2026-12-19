import type { BookingAgendaItem, BookingStatus } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  todayEntries,
  todaySummary,
  weekNumbers,
  weekWindow,
} from "./studio-today";

// Grenada has no daylight saving: local time is UTC-4 all year.
const ZONE = "America/Grenada";
const KEMAR = "33333333-3333-4333-8333-333333333333";
const DAY = "2026-12-18";

function booking(
  id: string,
  start: string,
  end: string,
  over: Partial<BookingAgendaItem> = {}
): BookingAgendaItem {
  return {
    id,
    provider_id: KEMAR,
    service_id: "55555555-5555-4555-8555-555555555555",
    service_name: "Cut",
    customer_id: "66666666-6666-4666-8666-666666666666",
    customer_name: `Customer ${id}`,
    starts_at: start,
    ends_at: end,
    status: "confirmed",
    price_minor: 5000,
    currency: "XCD",
    deposit_minor: 0,
    payment_kind: "deposit",
    source: "online",
    ...over,
  };
}

describe("todayEntries and todaySummary", () => {
  it("lists bookings in time order and leaves cancelled ones out", () => {
    const entries = todayEntries({
      bookings: [
        booking("late", "2026-12-18T16:00:00Z", "2026-12-18T16:30:00Z"),
        booking("gone", "2026-12-18T14:00:00Z", "2026-12-18T14:30:00Z", {
          status: "cancelled",
        }),
        booking("early", "2026-12-18T13:00:00Z", "2026-12-18T13:30:00Z"),
      ],
      providerNames: new Map([[KEMAR, "Kemar"]]),
    });
    expect(entries.map((entry) => entry.booking.id)).toEqual(["early", "late"]);
    expect(entries[0]?.providerName).toBe("Kemar");
    expect(todaySummary(entries)).toBe("2 bookings");
    expect(todaySummary(entries.slice(0, 1))).toBe("1 booking");
    expect(todaySummary([])).toBe("No bookings");
  });
});

describe("weekNumbers", () => {
  // Friday 18 December: this week is Mon 14 to Sun 20, last week Mon 7 to Sun 13.
  const base = {
    now: new Date("2026-12-18T15:00:00Z"),
    today: DAY,
    truncated: false,
    zone: ZONE,
  };
  const at = (day: string, hour: number, status: BookingStatus = "confirmed") =>
    booking(
      `${day}-${hour}`,
      `${day}T${String(hour + 4).padStart(2, "0")}:00:00Z`,
      `${day}T${String(hour + 5).padStart(2, "0")}:00:00Z`,
      { status }
    );

  it("counts this week, what is still to come, and no-shows", () => {
    const numbers = weekNumbers({
      ...base,
      bookings: [
        at("2026-12-14", 9, "completed"),
        at("2026-12-15", 9, "no_show"),
        at("2026-12-18", 9),
        at("2026-12-18", 14),
        at("2026-12-19", 10, "pending"),
        at("2026-12-16", 9, "cancelled"),
      ],
    });
    expect(numbers.total).toBe(5);
    expect(numbers.noShows).toBe(1);
    // 09:00 Friday has ended (now is 11:00 local); 14:00 and Saturday are ahead.
    expect(numbers.comingUp).toBe(2);
  });

  it("compares with last week in words", () => {
    const last = [at("2026-12-08", 9), at("2026-12-09", 9)];
    const up = weekNumbers({
      ...base,
      bookings: [
        ...last,
        at("2026-12-14", 9),
        at("2026-12-15", 9),
        at("2026-12-16", 9),
      ],
    });
    expect(up.comparison).toBe("Up 1 on last week");
    const down = weekNumbers({ ...base, bookings: [...last] });
    expect(down.comparison).toBe("Down 2 on last week");
    const same = weekNumbers({
      ...base,
      bookings: [...last, at("2026-12-14", 9), at("2026-12-15", 9)],
    });
    expect(same.comparison).toBe("Same as last week");
  });

  it("makes no comparison from a read that was cut off", () => {
    expect(
      weekNumbers({ ...base, bookings: [at("2026-12-14", 9)], truncated: true })
        .comparison
    ).toBeNull();
  });

  it("covers last Monday to this Sunday", () => {
    expect(weekWindow(DAY)).toEqual({ from: "2026-12-07", to: "2026-12-20" });
    expect(weekWindow("2026-12-14")).toEqual({
      from: "2026-12-07",
      to: "2026-12-20",
    });
  });
});
