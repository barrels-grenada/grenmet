import type { ShiftReportsPage } from "@barrelsgd/api-client";
import { ISSUE_TIMES } from "@barrelsgd/gms/products";
import { describe, expect, it } from "vitest";
import { START_HOURS } from "@/lib/aviationmet/taf";
import { grenadaClock } from "./clock";
import { dutiesFor, USUAL_SETTING } from "./duties";
import { TEST_HOURS } from "./shift-fixtures";
import type {
  DutyStatus,
  ProductRecord,
  ShiftRecords,
  ShiftWindow,
} from "./shift-status";
import {
  daysToRead,
  dutiesOf,
  inShift,
  shiftHours,
  shiftStatus,
  shiftsAround,
  stillOpen,
} from "./shift-status";

/** A moment in Grenada time. */
const at = (local: string) => new Date(`${local}:00-04:00`);

const NONE: ShiftRecords = {
  observations: { data: [], ok: true },
  products: { data: [], ok: true },
  reports: { message: "no", ok: false },
  tafIssueTime: "two_hours",
  tafs: { data: [], ok: true },
};

const issued = (
  kind: ProductRecord["kind"],
  issuedAt: string,
  more: Partial<ProductRecord> = {}
): ProductRecord => ({
  issuedAt,
  kind,
  publishedRevision: 2,
  revision: 2,
  ...more,
});

const products = (...data: ProductRecord[]): ShiftRecords => ({
  ...NONE,
  products: { data, ok: true },
});

function shiftAt(local: string): ShiftWindow {
  const [shift] = shiftsAround(at(local), TEST_HOURS).current;
  if (!shift) throw new Error("no shift");
  return shift;
}

function duty(rows: DutyStatus[], title: string, clock?: string): DutyStatus {
  const row = rows.find(
    (one) => one.title === title && (!clock || grenadaClock(one.at) === clock)
  );
  if (!row) throw new Error(`no ${title}`);
  return row;
}

describe("the duty settings", () => {
  it("cover each daily issue time of the product desk once", () => {
    for (const kind of [
      "morning",
      "midday",
      "evening",
      "outlook",
      "marine-forecast",
    ] as const) {
      const times = dutiesFor("two_hours").flatMap((one) =>
        one.type === "product" && one.kind === kind ? [one.time] : []
      );
      expect(times.sort(), kind).toEqual([...(ISSUE_TIMES[kind] ?? [])].sort());
    }
  });

  it("cover each routine TAF once and every hour once", () => {
    for (const office of ["two_hours", "one_hour", "undecided"] as const) {
      const starts = dutiesFor(office).flatMap((one) =>
        one.type === "taf"
          ? [(Number(one.time.slice(0, 2)) + 4 + one.leadHours) % 24]
          : []
      );
      expect(starts.sort((a, b) => a - b)).toEqual([...START_HOURS]);
    }
    const hours = dutiesFor("two_hours").flatMap((one) =>
      one.type === "observation" ? [Number(one.time.slice(0, 2))] : []
    );
    expect(hours.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 24 }, (_, hour) => hour)
    );
  });
});

describe("the forecasts an office saved", () => {
  const saved = [
    {
      grace_minutes: 30,
      kind: "midday" as const,
      season_from: "11-01",
      season_to: "02-28",
      shift: "morning" as const,
      time: "11:00",
    },
  ];
  const forecasts = (now: string) =>
    shiftStatus(shiftAt(now), { ...NONE, shiftDuties: saved }, at(now)).filter(
      (one) => one.type === "product"
    );

  it("replace the usual ones, with their own time and grace", () => {
    expect(forecasts("2026-12-24T11:29")).toMatchObject([
      { at: at("2026-12-24T11:00"), state: "not-started" },
    ]);
    expect(forecasts("2026-12-24T11:30")[0]?.state).toBe("late");
  });

  it("are owed in a season that runs over the new year", () => {
    expect(forecasts("2027-01-10T11:00")).toHaveLength(1);
    expect(forecasts("2026-10-31T11:00")).toHaveLength(0);
  });

  it("stay on the shift's own day when the roster moves its hours", () => {
    const [shift] = shiftsAround(at("2026-12-24T10:00"), {
      ...TEST_HOURS,
      morning: { end: "10:30", start: "06:00" },
    }).current;
    const times = dutiesOf(
      shift as NonNullable<typeof shift>,
      dutiesFor("undecided", [
        { kind: "morning", shift: "morning", time: "05:30" },
        { kind: "midday", shift: "morning", time: "11:00" },
      ])
    )
      .filter(({ duty }) => duty.type === "product")
      .map((one) => one.at);
    expect(times).toEqual([at("2026-12-24T05:30"), at("2026-12-24T11:00")]);
  });

  it("are looked for on both days of a shift that ends at midnight", () => {
    const { current } = shiftsAround(at("2026-12-24T17:00"), {
      ...TEST_HOURS,
      evening: { end: "00:00", start: "16:00" },
    });
    expect(daysToRead(current).grenada).toEqual(["2026-12-24", "2026-12-25"]);
  });

  it("start from the usual ones without a change", () => {
    expect(dutiesFor("undecided", USUAL_SETTING)).toHaveLength(
      dutiesFor("undecided").length
    );
  });

  it("knows whether a time is in the shift, also over midnight", () => {
    const { morning, night } = TEST_HOURS;
    expect(inShift("14:00", morning)).toBe(true);
    expect(inShift("14:01", morning)).toBe(false);
    expect(inShift("00:10", night)).toBe(true);
    expect(inShift("06:01", night)).toBe(false);
  });
});

describe("shiftHours", () => {
  const row = (code: string, start: string | null, end: string | null) => ({
    code,
    end_time: end,
    is_active: true,
    start_time: start,
  });

  it("takes the hours of the roster's shift list", () => {
    const result = shiftHours([
      row("M", "06:00:00", "14:00:00"),
      row("E", "14:00:00", "22:00:00"),
      row("N", "22:00:00", "06:00:00"),
      row("D", "08:00:00", "16:00:00"),
    ]);
    expect(result?.night).toEqual({ end: "06:00", start: "22:00" });
  });

  it("guesses nothing when a shift is missing, inactive or without times", () => {
    const morning = row("M", "06:00", "14:00");
    const evening = row("E", "14:00", "22:00");
    const night = row("N", "22:00", "06:00");
    expect(shiftHours([])).toBeNull();
    expect(shiftHours([morning, evening])).toBeNull();
    expect(
      shiftHours([morning, evening, { ...night, is_active: false }])
    ).toBeNull();
    expect(shiftHours([row("M", null, null), evening, night])).toBeNull();
  });
});

describe("shiftsAround", () => {
  it.each([
    ["2026-12-24T05:44", ["night"], "evening"],
    ["2026-12-24T05:45", ["morning", "night"], "evening"],
    ["2026-12-24T06:00", ["morning"], "night"],
    ["2026-12-24T14:00", ["evening"], "morning"],
    ["2026-12-24T22:15", ["night"], "evening"],
    ["2026-12-25T00:10", ["night"], "evening"],
  ])("at %s", (now, current, previous) => {
    const around = shiftsAround(at(now), TEST_HOURS);
    expect(around.current.map((shift) => shift.key)).toEqual(current);
    expect(around.previous?.key).toBe(previous);
  });

  it("starts a night after midnight on the day before", () => {
    const shift = shiftAt("2026-12-25T00:10");
    expect(shift.start).toEqual(at("2026-12-24T22:15"));
    expect(shift.end).toEqual(at("2026-12-25T06:00"));
  });
});

describe("dutiesOf", () => {
  it("puts the duties of a night on both sides of midnight", () => {
    const due = dutiesOf(shiftAt("2026-12-31T23:00"));
    expect(due[0]?.at).toEqual(at("2026-12-31T23:00"));
    expect(due.at(-1)?.at).toEqual(at("2027-01-01T06:00"));
    expect(due).toHaveLength(8 + 2 + 1);
  });

  it("gives every hour and TAF of a day to one shift, whatever the hours", () => {
    for (const hours of [
      TEST_HOURS,
      {
        // An overlap of two hours, and a gap of one.
        morning: { end: "15:00", start: "07:00" },
        evening: { end: "22:00", start: "13:00" },
        night: { end: "07:00", start: "23:00" },
      },
    ]) {
      const { current, previous } = shiftsAround(at("2026-12-25T23:30"), hours);
      const [night] = current;
      const before = shiftsAround(at("2026-12-25T13:30"), hours);
      const shifts = [night, previous, ...before.current, before.previous];
      const once = new Map(
        shifts.flatMap((shift) =>
          shift ? [[shift.start.getTime(), shift] as const] : []
        )
      );
      const times = [...once.values()].flatMap((shift) =>
        dutiesOf(shift)
          .filter(({ duty: one }) => one.type !== "product")
          .map(({ at: due, duty: one }) => `${one.type} ${due.toISOString()}`)
      );
      expect(new Set(times).size).toBe(times.length);
      // Four shifts: from the night of the 24th to that of the 25th.
      expect(once.size).toBe(4);
      const covered = times.filter((time) => time.startsWith("observation"));
      const first = Math.min(
        ...covered.map((time) => Date.parse(time.slice(12)))
      );
      expect(covered).toContain(
        `observation ${new Date(first + 24 * 3_600_000).toISOString()}`
      );
      const day = covered.filter(
        (time) => Date.parse(time.slice(12)) < first + 24 * 3_600_000
      );
      expect(day).toHaveLength(24);
    }
  });

  it("owes the outlook from 1 June to 30 November only", () => {
    const outlooks = (local: string) =>
      dutiesOf(shiftAt(local)).filter(
        ({ duty: one }) => one.type === "product" && one.kind === "outlook"
      ).length;
    expect(outlooks("2026-11-30T15:00")).toBe(2);
    expect(outlooks("2026-12-01T15:00")).toBe(0);
    // The night of 30 November owes its outlook at 02:00 on 1 December.
    expect(outlooks("2026-11-30T23:00")).toBe(0);
    expect(outlooks("2026-05-31T23:00")).toBe(1);
  });

  it("names every day that must be read", () => {
    const { current, previous } = shiftsAround(
      at("2026-12-25T00:10"),
      TEST_HOURS
    );
    const shifts = previous ? [...current, previous] : current;
    expect(daysToRead(shifts)).toEqual({
      grenada: ["2026-12-24", "2026-12-25"],
      utc: ["2026-12-24", "2026-12-25"],
    });
  });
});

describe("shiftStatus for products", () => {
  const morning = shiftAt("2026-12-24T09:00");
  const state = (records: ShiftRecords, now: string) =>
    duty(shiftStatus(morning, records, at(now)), "Morning Forecast");

  it("is late 15 minutes after its time, not before", () => {
    expect(state(NONE, "2026-12-24T06:30").state).toBe("not-started");
    expect(state(NONE, "2026-12-24T07:14").state).toBe("not-started");
    expect(state(NONE, "2026-12-24T07:15").state).toBe("late");
  });

  it("tells a draft, also when it is late", () => {
    const records = products(
      issued("morning", "2026-12-24T07:00", { publishedRevision: null })
    );
    expect(state(records, "2026-12-24T06:50").state).toBe("draft");
    expect(state(records, "2026-12-24T08:00")).toMatchObject({
      draftSaved: true,
      state: "late",
    });
  });

  it("is issued only by the publication of the same kind and day", () => {
    const now = "2026-12-24T08:00";
    const one = (kind: ProductRecord["kind"], day: string) =>
      state(products(issued(kind, day)), now).state;
    expect(one("morning", "2026-12-24T07:00")).toBe("issued");
    expect(one("morning", "2026-12-23T07:00")).toBe("late");
    expect(one("midday", "2026-12-24T12:00")).toBe("late");
    expect(one("morning", "")).toBe("late");
  });

  it("matches the published and draft marine revisions to their own days", () => {
    const marine = {
      ...issued("marine-forecast", "2026-12-29T05:00", { revision: 3 }),
      publishedIssuedAt: "2026-12-28T05:00",
    };
    const records = products(marine);
    const atDawn = (day: string, now: string) =>
      duty(
        shiftStatus(shiftAt(`${day}T05:30`), records, at(now)),
        "Marine Forecast"
      );
    expect(atDawn("2026-12-28", "2026-12-28T05:30").state).toBe("issued");
    expect(atDawn("2026-12-29", "2026-12-29T05:10").state).toBe("draft");
  });

  it("asks for a look when it was saved again after it was published", () => {
    const again = issued("morning", "2026-12-24T07:00", { revision: 3 });
    expect(state(products(again), "2026-12-24T08:00").state).toBe("check");
  });

  it("never calls a duty late when the records could not be read", () => {
    const failed = { message: "down", ok: false as const };
    const rows = shiftStatus(
      morning,
      {
        observations: failed,
        products: failed,
        reports: failed,
        tafIssueTime: "undecided",
        tafs: failed,
      },
      at("2026-12-24T13:59")
    );
    expect(new Set(rows.map((row) => row.state))).toEqual(
      new Set(["elsewhere", "unknown"])
    );
    expect(stillOpen(rows)).toEqual([]);
  });

  it("keeps the outlooks of one day apart by their hour", () => {
    const evening = shiftAt("2026-09-10T15:00");
    const rows = (issuedAt: string) =>
      shiftStatus(
        evening,
        products(issued("outlook", issuedAt)),
        at("2026-09-10T21:00")
      );
    const title = "Tropical Weather Outlook";
    const early = rows("2026-09-10T13:40");
    expect(duty(early, title, "14:00").state).toBe("issued");
    expect(duty(early, title, "20:00").state).toBe("late");
    const evenings = rows("2026-09-10T20:10");
    expect(duty(evenings, title, "14:00").state).toBe("late");
    expect(duty(evenings, title, "20:00").state).toBe("issued");
  });

  it("gives the 14:00 outlook half an hour", () => {
    const evening = shiftAt("2026-09-10T15:00");
    const outlook = (now: string) =>
      duty(
        shiftStatus(evening, NONE, at(now)),
        "Tropical Weather Outlook",
        "14:00"
      ).state;
    expect(outlook("2026-09-10T14:29")).toBe("not-started");
    expect(outlook("2026-09-10T14:30")).toBe("late");
  });
});

describe("shiftStatus for SPECIs", () => {
  it("gives one to the shift that ends, while two overlap", () => {
    const seen = "2026-12-24T09:50:00Z";
    const reports: ShiftRecords["reports"] = {
      data: {
        can_record: false,
        found: [
          {
            for_at: seen,
            found_at: seen,
            kind: "SPECI",
            received_at: null,
            text: "SPECI TGPY",
            unreadable: null,
          },
        ],
        metar_answered: seen
          ? [{ first: "2026-12-24T00:00:00Z", last: seen }]
          : [],
        sent: [],
        taf_answered: [],
      },
      ok: true,
    };
    const now = at("2026-12-24T05:55");
    const holders = shiftsAround(now, TEST_HOURS).current.filter((shift) =>
      shiftStatus(shift, { ...NONE, reports }, now).some((one) =>
        one.title.startsWith("SPECI")
      )
    );
    expect(holders.map((shift) => shift.key)).toEqual(["night"]);
  });
});

describe("shiftStatus for TAFs", () => {
  const morning = shiftAt("2026-12-24T13:00");
  const now = at("2026-12-24T13:00");
  const taf = (
    status: "cancelled" | "checked" | "discarded" | "draft" | "issued",
    validFrom = "2026-12-24T18:00:00Z"
  ): ShiftRecords => ({
    ...NONE,
    tafs: {
      data: [
        {
          aerodrome: "TGPY",
          message_type: "TAF",
          status,
          valid_from: validFrom,
        },
      ],
      ok: true,
    },
  });
  const state = (records: ShiftRecords, tafsIssuedHere: boolean) =>
    duty(shiftStatus(morning, records, now, { tafsIssuedHere }), "TAF from 18Z")
      .state;

  it("does not call a TAF late while they are issued elsewhere", () => {
    expect(state(NONE, false)).toBe("elsewhere");
    expect(state(taf("issued"), false)).toBe("elsewhere");
  });

  it("follows the TAF of the same start once they are issued here", () => {
    expect(state(NONE, true)).toBe("late");
    // A practice draft hides neither a sending nor a late one.
    expect(state(taf("draft"), false)).toBe("elsewhere");
    const outside = (found: ShiftReportsPage["found"]): ShiftRecords => ({
      ...taf("draft"),
      reports: {
        data: {
          can_record: true,
          found,
          metar_answered: [],
          sent: [],
          taf_answered: [
            { first: "2026-12-24T00:00:00Z", last: now.toISOString() },
          ],
        },
        ok: true,
      },
    });
    expect(state(outside([]), false)).toBe("late");
    // Issued in the desk here is practice too: it never left the office.
    const practice = { ...outside([]), tafs: taf("issued").tafs };
    expect(state(practice, false)).toBe("late");
    const arrived = {
      for_at: "2026-12-24T18:00:00Z",
      found_at: "2026-12-24T16:06:00Z",
      kind: "TAF" as const,
      received_at: null,
      text: "TAF TGPY",
      unreadable: null,
    };
    expect(state(outside([arrived]), false)).toBe("issued");
    expect(state(taf("issued"), true)).toBe("issued");
    expect(state(taf("issued", "2026-12-24T12:00:00Z"), true)).toBe("late");
    expect(state(taf("checked"), true)).toBe("late");
    expect(state(taf("discarded"), true)).toBe("late");
    expect(state(taf("cancelled"), true)).toBe("issued");
  });
});

describe("shiftStatus for TAFs by the time the office chose", () => {
  const row = (tafIssueTime: ShiftRecords["tafIssueTime"], now: string) =>
    shiftStatus(shiftAt(now), { ...NONE, tafIssueTime }, at(now), {
      tafsIssuedHere: true,
    }).find((one) => one.title === "TAF from 18Z");

  it.each([
    // Its validity starts at 14:00 in Grenada, and the grace is 15 minutes.
    ["two_hours", "2026-12-24T12:15"],
    ["undecided", "2026-12-24T13:15"],
    ["one_hour", "2026-12-24T13:15"],
  ] as const)("%s: late from %s and not before", (issueTime, late) => {
    const before = late.replace(":15", ":14");
    expect(row(issueTime, late)?.state).toBe("late");
    expect(row(issueTime, before)?.state).toBe("not-started");
  });

  it("gives the last moment while both times are accepted", () => {
    const open = row("undecided", "2026-12-24T12:30");
    expect(open?.at).toEqual(at("2026-12-24T12:00"));
    expect(open?.dueBy).toEqual(at("2026-12-24T13:00"));
    expect(open?.forAt).toEqual(at("2026-12-24T14:00"));
    expect(row("one_hour", "2026-12-24T12:30")?.dueBy).toBeUndefined();
  });

  it("does not call one that arrived at one hour late", () => {
    const now = "2026-12-24T13:30";
    const arrived = (tafIssueTime: ShiftRecords["tafIssueTime"]) =>
      shiftStatus(
        shiftAt(now),
        {
          ...NONE,
          reports: {
            data: {
              can_record: false,
              found: [
                {
                  for_at: "2026-12-24T18:00:00Z",
                  found_at: "2026-12-24T17:06:00Z",
                  kind: "TAF",
                  received_at: "2026-12-24T17:02:00Z",
                  text: "TAF TGPY",
                  unreadable: null,
                },
              ],
              metar_answered: [],
              sent: [],
              taf_answered: [],
            },
            ok: true,
          },
          tafIssueTime,
        },
        at(now)
      ).find((one) => one.title === "TAF from 18Z")?.doubt;
    expect(arrived("undecided")).toBeUndefined();
    expect(arrived("one_hour")).toBeUndefined();
    expect(arrived("two_hours")).toBe("arrived-late");
  });
});

describe("shiftStatus for observations", () => {
  const morning = shiftAt("2026-12-24T09:00");
  const now = at("2026-12-24T09:50");
  type Hour = Extract<
    ShiftRecords["observations"],
    { ok: true }
  >["data"][number];
  const row = (more: Partial<Hour>) =>
    shiftStatus(
      morning,
      {
        ...NONE,
        observations: {
          data: [{ hour: "2026-12-24T13:00:00Z", status: "pending", ...more }],
          ok: true,
        },
      },
      now
    ).filter((one) => one.type === "observation");

  it("leaves out the hours the station does not report", () => {
    const rows = row({ status: "sent" });
    expect(rows).toHaveLength(1);
    expect(rows[0] && grenadaClock(rows[0].at)).toBe("09:00");
  });

  it.each([
    [{ status: "sent" }, "issued", "Sent"],
    [{ status: "late" }, "issued", "Sent late"],
    [
      { observation_state: "accepted", status: "recorded" },
      "issued",
      "Approved, not sent",
    ],
    [{ observation_state: "draft", status: "recorded" }, "late", undefined],
    [{ status: "missing" }, "late", undefined],
    // The register has its own, longer grace.
    [{ status: "pending" }, "not-started", undefined],
  ] as const)("reads %o", (hour, state, note) => {
    expect(row(hour)[0]).toMatchObject({ state });
    expect(row(hour)[0]?.note).toBe(note);
  });
});
