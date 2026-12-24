import type { RosterCalendarEntry } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { shiftsByDay } from "./my-shifts";

function entry(over: Partial<RosterCalendarEntry>): RosterCalendarEntry {
  return {
    all_day: false,
    assignment_date: "2026-12-24",
    category: "WORK",
    display_name: "Ann Example",
    is_draft: false,
    label: "Morning",
    shift_code: "M",
    user_id: "u1",
    ...over,
  };
}

describe("shiftsByDay", () => {
  it("keeps the published working shift of each day", () => {
    expect(
      shiftsByDay([
        entry({}),
        entry({ assignment_date: "2026-12-25", shift_code: "N" }),
      ])
    ).toEqual({ "2026-12-24": "M", "2026-12-25": "N" });
  });

  it("leaves out drafts, days off, leave and days with two shifts", () => {
    expect(
      shiftsByDay([
        entry({ is_draft: true }),
        entry({ assignment_date: "2026-12-25", category: "OFF" }),
        entry({ assignment_date: "2026-12-27", availability: "LEAVE" }),
        entry({ assignment_date: "2026-12-26" }),
        entry({ assignment_date: "2026-12-26", shift_code: "N" }),
      ])
    ).toEqual({});
  });
});
