import type {
  BookingAgendaItem,
  BookingExceptionPublic,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { BlockBooking } from "./agenda-blocks";
import {
  blockBounds,
  blockPartLabel,
  blockPartOn,
  blocksByDay,
  mergeDayEntries,
  onlyBlocks,
  overlappingBookings,
} from "./agenda-blocks";

// America/Grenada is UTC-4 all year: 09:00 local is 13:00 UTC.
const ZONE = "America/Grenada";
const LEAVE = "55555555-5555-4555-8555-555555555555";
const OTHER = "66666666-6666-4666-8666-666666666666";
const PROVIDER = "33333333-3333-4333-8333-333333333333";

function block(
  overrides: Partial<BookingExceptionPublic> = {}
): BookingExceptionPublic {
  return {
    id: LEAVE,
    provider_id: PROVIDER,
    kind: "time_off",
    starts_at: "2026-11-20T13:00:00Z",
    ends_at: "2026-11-20T14:00:00Z",
    reason: null,
    ...overrides,
  };
}

function booking(starts: string): BookingAgendaItem {
  return { id: starts, starts_at: starts } as unknown as BookingAgendaItem;
}

describe("blockBounds", () => {
  it("covers whole business-clock days, end exclusive", () => {
    expect(blockBounds("2026-11-20", "2026-11-20", ZONE)).toEqual({
      startsFrom: "2026-11-20T04:00:00.000Z",
      endsBefore: "2026-11-21T04:00:00.000Z",
    });
  });

  it("spans a week from Monday to the day after Sunday", () => {
    const bounds = blockBounds("2026-11-16", "2026-11-22", ZONE);
    expect(bounds.startsFrom).toBe("2026-11-16T04:00:00.000Z");
    expect(bounds.endsBefore).toBe("2026-11-23T04:00:00.000Z");
  });
});

describe("onlyBlocks", () => {
  it("leaves out extra hours, which open time rather than block it", () => {
    const rows = [block(), block({ id: OTHER, kind: "extra_hours" })];
    expect(onlyBlocks(rows).map((row) => row.id)).toEqual([LEAVE]);
  });
});

describe("blocksByDay", () => {
  it("puts a block on the day it starts", () => {
    const byDay = blocksByDay([block()], ["2026-11-20", "2026-11-21"], ZONE);
    expect(byDay.get("2026-11-20")).toHaveLength(1);
    expect(byDay.get("2026-11-21")).toHaveLength(0);
  });

  it("shows a block over several days on each day it touches", () => {
    const multi = block({
      starts_at: "2026-11-20T13:00:00Z",
      ends_at: "2026-11-22T21:00:00Z",
    });
    const byDay = blocksByDay(
      [multi],
      ["2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"],
      ZONE
    );
    expect(byDay.get("2026-11-19")).toHaveLength(0);
    expect(byDay.get("2026-11-20")).toHaveLength(1);
    expect(byDay.get("2026-11-21")).toHaveLength(1);
    expect(byDay.get("2026-11-22")).toHaveLength(1);
  });

  it("does not put a block that ends exactly at local midnight on the next day", () => {
    // 00:00 local on 21 Nov is 04:00 UTC: the block is all of 20 Nov.
    const overnight = block({
      starts_at: "2026-11-20T13:00:00Z",
      ends_at: "2026-11-21T04:00:00Z",
    });
    const byDay = blocksByDay([overnight], ["2026-11-20", "2026-11-21"], ZONE);
    expect(byDay.get("2026-11-20")).toHaveLength(1);
    expect(byDay.get("2026-11-21")).toHaveLength(0);
  });

  it("sorts a day's blocks earliest first", () => {
    const late = block({
      id: OTHER,
      starts_at: "2026-11-20T18:00:00Z",
      ends_at: "2026-11-20T19:00:00Z",
    });
    const byDay = blocksByDay([late, block()], ["2026-11-20"], ZONE);
    expect(byDay.get("2026-11-20")?.map((row) => row.id)).toEqual([
      LEAVE,
      OTHER,
    ]);
  });
});

describe("mergeDayEntries", () => {
  it("interleaves bookings and blocks by start time, keeping each kind", () => {
    const entries = mergeDayEntries(
      [booking("2026-11-20T15:00:00Z"), booking("2026-11-20T12:00:00Z")],
      [block()]
    );
    expect(
      entries.map((entry) => `${entry.kind}:${entry.item.starts_at}`)
    ).toEqual([
      "booking:2026-11-20T12:00:00Z",
      "block:2026-11-20T13:00:00Z",
      "booking:2026-11-20T15:00:00Z",
    ]);
  });
});

// en-GB 12-hour times can use a narrow no-break space; compare loosely.
const words = (text: string) => text.replace(/\s+/gu, " ").toLowerCase();
const MON = "2026-11-16";
const TUE = "2026-11-17";
const WED = "2026-11-18";

describe("blockPartOn and blockPartLabel", () => {
  // Monday 18:00 to Wednesday 09:00 on the business clock.
  const multi = block({
    starts_at: "2026-11-16T22:00:00Z",
    ends_at: "2026-11-18T13:00:00Z",
  });

  it("shows the start on the first day", () => {
    expect(words(blockPartLabel(blockPartOn(multi, MON, ZONE)))).toBe(
      "from 6:00 pm"
    );
  });

  it("shows all day on a day wholly inside the block", () => {
    expect(blockPartOn(multi, TUE, ZONE)).toEqual({ kind: "all" });
    expect(blockPartLabel(blockPartOn(multi, TUE, ZONE))).toBe("All day");
  });

  it("shows the end on the last day", () => {
    expect(words(blockPartLabel(blockPartOn(multi, WED, ZONE)))).toBe(
      "until 9:00 am"
    );
  });

  it("shows a range on a day it starts and ends on", () => {
    const single = block({
      starts_at: "2026-11-17T13:00:00Z",
      ends_at: "2026-11-17T14:00:00Z",
    });
    expect(words(blockPartLabel(blockPartOn(single, TUE, ZONE)))).toBe(
      "9:00 am to 10:00 am"
    );
  });

  it("treats a block that starts at midnight as open at the start", () => {
    // Tuesday 00:00 to Wednesday 00:00 local: all of Tuesday, not "12:00 AM".
    const midnight = block({
      starts_at: "2026-11-17T04:00:00Z",
      ends_at: "2026-11-18T04:00:00Z",
    });
    expect(blockPartOn(midnight, TUE, ZONE)).toEqual({ kind: "all" });
  });

  it("treats a block that ends at the next midnight as open at the end", () => {
    // Monday 18:00 to Tuesday 00:00 local: from 6 pm on Monday, nothing after.
    const overnight = block({
      starts_at: "2026-11-16T22:00:00Z",
      ends_at: "2026-11-17T04:00:00Z",
    });
    expect(words(blockPartLabel(blockPartOn(overnight, MON, ZONE)))).toBe(
      "from 6:00 pm"
    );
  });

  it("keeps a multi-day block on each of its days through blocksByDay", () => {
    const byDay = blocksByDay([multi], [MON, TUE, WED], ZONE);
    expect(byDay.get(MON)).toHaveLength(1);
    expect(byDay.get(TUE)).toHaveLength(1);
    expect(byDay.get(WED)).toHaveLength(1);
  });
});

describe("overlappingBookings", () => {
  const MAYA = "33333333-3333-4333-8333-333333333333";
  const KOFI = "66666666-6666-4666-8666-666666666666";
  const DAY = "2026-11-20";
  const booking = (
    id: string,
    overrides: Partial<BlockBooking> = {}
  ): BlockBooking => ({
    id,
    customer_name: `Customer ${id}`,
    ends_at: "2026-11-20T14:00:00Z",
    provider_id: MAYA,
    service_name: "Massage",
    starts_at: "2026-11-20T13:30:00Z",
    status: "confirmed",
    ...overrides,
  });

  it("lists a booking for the same person that overlaps the typed time", () => {
    const found = overlappingBookings(
      [booking("a")],
      MAYA,
      `${DAY}T09:00`,
      `${DAY}T10:00`,
      ZONE
    );
    expect(found.map((item) => item.id)).toEqual(["a"]);
  });

  it("leaves out another person's bookings", () => {
    expect(
      overlappingBookings(
        [booking("a", { provider_id: KOFI })],
        MAYA,
        `${DAY}T09:00`,
        `${DAY}T10:00`,
        ZONE
      )
    ).toEqual([]);
  });

  it("leaves out a booking that only touches the typed time", () => {
    // Starts exactly when the block ends.
    expect(
      overlappingBookings(
        [
          booking("b", {
            starts_at: "2026-11-20T14:00:00Z",
            ends_at: "2026-11-20T14:30:00Z",
          }),
        ],
        MAYA,
        `${DAY}T09:00`,
        `${DAY}T10:00`,
        ZONE
      )
    ).toEqual([]);
  });

  it("leaves out a cancelled booking", () => {
    expect(
      overlappingBookings(
        [booking("c", { status: "cancelled" })],
        MAYA,
        `${DAY}T09:00`,
        `${DAY}T10:00`,
        ZONE
      )
    ).toEqual([]);
  });

  it("returns nothing while the typed window is not valid", () => {
    expect(
      overlappingBookings(
        [booking("a")],
        MAYA,
        `${DAY}T10:00`,
        `${DAY}T09:00`,
        ZONE
      )
    ).toEqual([]);
  });
});
