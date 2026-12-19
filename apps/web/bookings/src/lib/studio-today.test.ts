import type {
  BookingAgendaItem,
  BookingExceptionPublic,
  BookingProviderSettings,
  BookingStatus,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  freeSlots,
  shortestServiceMinutes,
  todayEntries,
  todaySummary,
  weekNumbers,
  weekWindow,
} from "./studio-today";

// Grenada has no daylight saving: local time is UTC-4 all year.
const ZONE = "America/Grenada";
const KEMAR = "33333333-3333-4333-8333-333333333333";
const NADIA = "44444444-4444-4444-8444-444444444444";
// Friday 18 December 2026, 07:00 local.
const EARLY = new Date("2026-12-18T11:00:00Z");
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

function provider(
  id: string,
  over: Partial<BookingProviderSettings> = {}
): BookingProviderSettings {
  return {
    id,
    name: id === KEMAR ? "Kemar" : "Nadia",
    user_id: null,
    active: true,
    sort_order: 0,
    service_ids: [],
    // Friday is weekday 4 (Monday = 0): 09:00 to 12:00 local.
    working_hours: [
      { weekday: 4, start_time: "09:00:00", end_time: "12:00:00" },
    ],
    ...over,
  };
}

const SERVICES = [{ active: true, duration_min: 30, id: "s1" }];

function slotTimes(slots: { endsAt: string; startsAt: string }[]) {
  return slots.map((slot) => [slot.startsAt, slot.endsAt]);
}

describe("shortestServiceMinutes", () => {
  it("takes the shortest active service the provider offers", () => {
    const services = [
      { active: true, duration_min: 45, id: "a" },
      { active: true, duration_min: 20, id: "b" },
      { active: false, duration_min: 10, id: "c" },
      { active: true, duration_min: 15, id: "d" },
    ];
    expect(shortestServiceMinutes({ service_ids: [] }, services)).toBe(15);
    expect(shortestServiceMinutes({ service_ids: ["a", "b"] }, services)).toBe(
      20
    );
  });

  it("is null when there is nothing to book", () => {
    expect(shortestServiceMinutes({ service_ids: [] }, [])).toBeNull();
    expect(
      shortestServiceMinutes({ service_ids: ["z"] }, [
        { active: true, duration_min: 30, id: "a" },
      ])
    ).toBeNull();
  });
});

describe("freeSlots", () => {
  const input = {
    blocks: [] as BookingExceptionPublic[],
    bookings: [] as BookingAgendaItem[],
    day: DAY,
    now: EARLY,
    providers: [provider(KEMAR)],
    services: SERVICES,
    zone: ZONE,
  };

  it("gives the whole working period when nothing is booked", () => {
    expect(slotTimes(freeSlots(input))).toEqual([
      ["2026-12-18T13:00:00.000Z", "2026-12-18T16:00:00.000Z"],
    ]);
  });

  it("takes booked time out and keeps the gaps, in business time", () => {
    const slots = freeSlots({
      ...input,
      bookings: [booking("a", "2026-12-18T14:00:00Z", "2026-12-18T14:30:00Z")],
    });
    // 09:00-10:00 and 10:30-12:00 local.
    expect(slotTimes(slots)).toEqual([
      ["2026-12-18T13:00:00.000Z", "2026-12-18T14:00:00.000Z"],
      ["2026-12-18T14:30:00.000Z", "2026-12-18T16:00:00.000Z"],
    ]);
  });

  it("frees time that a cancelled booking held", () => {
    const slots = freeSlots({
      ...input,
      bookings: [
        booking("a", "2026-12-18T14:00:00Z", "2026-12-18T14:30:00Z", {
          status: "cancelled",
        }),
      ],
    });
    expect(slots).toHaveLength(1);
  });

  it("ignores other people's bookings", () => {
    const slots = freeSlots({
      ...input,
      bookings: [
        booking("a", "2026-12-18T14:00:00Z", "2026-12-18T14:30:00Z", {
          provider_id: NADIA,
        }),
      ],
    });
    expect(slots).toHaveLength(1);
  });

  it("drops a gap shorter than the shortest service", () => {
    const slots = freeSlots({
      ...input,
      bookings: [booking("a", "2026-12-18T13:00:00Z", "2026-12-18T15:45:00Z")],
    });
    // 11:45-12:00 is 15 minutes; the shortest service is 30.
    expect(slots).toEqual([]);
  });

  it("takes blocked time (time off) out, but not extra hours", () => {
    const block = (
      kind: "time_off" | "extra_hours"
    ): BookingExceptionPublic => ({
      id: "x",
      provider_id: KEMAR,
      kind,
      starts_at: "2026-12-18T13:00:00Z",
      ends_at: "2026-12-18T15:00:00Z",
      reason: null,
    });
    expect(
      slotTimes(freeSlots({ ...input, blocks: [block("time_off")] }))
    ).toEqual([["2026-12-18T15:00:00.000Z", "2026-12-18T16:00:00.000Z"]]);
    expect(
      freeSlots({ ...input, blocks: [block("extra_hours")] })
    ).toHaveLength(1);
  });

  it("starts at the next quarter hour when the day is today", () => {
    // 10:07 local.
    const now = new Date("2026-12-18T14:07:00Z");
    expect(slotTimes(freeSlots({ ...input, now }))).toEqual([
      ["2026-12-18T14:15:00.000Z", "2026-12-18T16:00:00.000Z"],
    ]);
  });

  it("offers nothing once the working period is over", () => {
    const now = new Date("2026-12-18T20:00:00Z");
    expect(freeSlots({ ...input, now })).toEqual([]);
  });

  it("offers nothing on a day the person does not work", () => {
    expect(
      freeSlots({
        ...input,
        providers: [
          provider(KEMAR, {
            working_hours: [
              { weekday: 0, start_time: "09:00:00", end_time: "12:00:00" },
            ],
          }),
        ],
      })
    ).toEqual([]);
  });

  it("skips retired people and people with no service to book", () => {
    expect(
      freeSlots({ ...input, providers: [provider(KEMAR, { active: false })] })
    ).toEqual([]);
    expect(freeSlots({ ...input, services: [] })).toEqual([]);
  });

  it("keeps a break between two periods out of the free time", () => {
    const slots = freeSlots({
      ...input,
      providers: [
        provider(KEMAR, {
          working_hours: [
            { weekday: 4, start_time: "09:00:00", end_time: "10:00:00" },
            { weekday: 4, start_time: "11:00:00", end_time: "12:00:00" },
          ],
        }),
      ],
    });
    expect(slots).toHaveLength(2);
  });
});

describe("todayEntries and todaySummary", () => {
  it("lists bookings and free slots in time order and leaves cancelled out", () => {
    const names = new Map([[KEMAR, "Kemar"]]);
    const entries = todayEntries({
      bookings: [
        booking("late", "2026-12-18T16:00:00Z", "2026-12-18T16:30:00Z"),
        booking("gone", "2026-12-18T14:00:00Z", "2026-12-18T14:30:00Z", {
          status: "cancelled",
        }),
        booking("early", "2026-12-18T13:00:00Z", "2026-12-18T13:30:00Z"),
      ],
      providerNames: names,
      slots: [
        {
          providerId: KEMAR,
          providerName: "Kemar",
          startsAt: "2026-12-18T13:30:00.000Z",
          endsAt: "2026-12-18T16:00:00.000Z",
        },
      ],
    });
    expect(
      entries.map((entry) =>
        entry.kind === "booking" ? entry.booking.id : "free"
      )
    ).toEqual(["early", "free", "late"]);
    const first = entries[0];
    expect(first?.kind === "booking" && first.providerName).toBe("Kemar");
    expect(todaySummary(entries, true)).toBe("2 bookings, 1 free slot");
    expect(todaySummary(entries, false)).toBe("2 bookings");
    expect(todaySummary([], false)).toBe("No bookings");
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
