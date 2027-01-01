import type { HandoverPublic, ShiftReportsPage } from "@barrelsgd/api-client";
import { expect, it } from "vitest";
import type { HandoverSources } from "./handover";
import { carriedItems, handoverLines, shiftsToHandOver } from "./handover";
import { TEST_HOURS } from "./shift-fixtures";
import { shiftStatus, shiftsAround } from "./shift-status";

// 13:45 in Grenada, near the end of the morning shift.
const NOW = new Date("2026-12-24T17:45:00Z");
const around = shiftsAround(NOW, TEST_HOURS);
const [morning] = around.current;

const REPORT_LINE =
  "1 of 8 METARs known to be sent. Not seen outside: 11Z, 12Z, 13Z, 14Z, 16Z. Could not be checked: 17Z. Not due long enough to tell: 18Z";
const NO_REPORTS: ShiftReportsPage = {
  can_record: false,
  found: [],
  metar_answered: [],
  sent: [],
  taf_answered: [],
};
const seen = (kind: "METAR" | "SPECI" | "TAF", for_at: string) => ({
  for_at,
  found_at: for_at,
  kind,
  received_at: null,
  text: `${kind} TGPY`,
  unreadable: null,
});
const REPORTS: ShiftReportsPage = {
  ...NO_REPORTS,
  found: [
    seen("METAR", "2026-12-24T15:00:00Z"),
    seen("SPECI", "2026-12-24T15:23:00Z"),
  ],
  metar_answered: [
    { first: "2026-12-24T00:00:00Z", last: "2026-12-24T16:46:00Z" },
  ],
};

const SOURCES: HandoverSources = {
  aerodromeWarnings: {
    data: [
      {
        text: "TGPY AD WRNG 1",
        valid_from: "2026-12-24T16:00:00Z",
        valid_to: "2026-12-24T20:00:00Z",
      },
      {
        text: "TGPY AD WRNG 2",
        valid_from: "2026-12-24T18:15:00Z",
        valid_to: "2026-12-24T22:00:00Z",
      },
      {
        text: "TGPY AD WRNG 0",
        valid_from: "2026-12-24T12:00:00Z",
        valid_to: "2026-12-24T14:00:00Z",
      },
    ],
    ok: true,
  },
  alerts: { data: ["Small craft advisory. Moderate"], ok: true },
  metar: {
    data: { observedAt: "2026-12-24T17:00:00Z", raw: "METAR TGPY 241700Z" },
    ok: true,
  },
  records: {
    observations: {
      data: [
        { hour: "2026-12-24T15:00:00Z", status: "sent" },
        { hour: "2026-12-24T16:00:00Z", status: "missing" },
      ],
      ok: true,
    },
    products: {
      data: [
        {
          issuedAt: "2026-12-24T07:00",
          kind: "morning",
          publishedRevision: 1,
          revision: 1,
        },
      ],
      ok: true,
    },
    reports: { data: REPORTS, ok: true },
    tafIssueTime: "two_hours",
    tafs: { message: "Your account cannot read the TAFs.", ok: false },
  },
};

const linesFor = (sources: HandoverSources) =>
  handoverLines(
    morning ? shiftStatus(morning, sources.records, NOW) : [],
    sources,
    NOW
  );

const handover = (changes: Partial<HandoverPublic>): HandoverPublic => ({
  accepted_at: null,
  accepted_by_name: null,
  corrected_by_id: null,
  corrects_id: null,
  created_at: "2026-12-24T17:45:00Z",
  created_by_me: false,
  created_by_name: null,
  id: "avh_1",
  items: [],
  lines: [],
  notes: [],
  period_from: "2026-12-24T09:30:00Z",
  period_to: "2026-12-24T18:00:00Z",
  remark: null,
  removals: [],
  corrections: [],
  shift_code: "M",
  shift_title: "Morning shift",
  ...changes,
});

it("names the METARs that came late or that nobody could check", () => {
  const reports: ShiftReportsPage = {
    ...NO_REPORTS,
    found: [
      {
        ...seen("METAR", "2026-12-24T11:00:00Z"),
        received_at: "2026-12-24T12:40:00Z",
      },
    ],
    metar_answered: [
      { first: "2026-12-24T00:00:00Z", last: "2026-12-24T11:06:00Z" },
    ],
    sent: [
      {
        channel: "edis",
        created_at: "2026-12-24T12:03:00Z",
        created_by_name: null,
        for_at: "2026-12-24T12:00:00Z",
        id: "avs_1",
        kind: "METAR",
        replaces_id: null,
        sent_at: "2026-12-24T12:02:00Z",
      },
    ],
  };
  const lines = linesFor({
    ...SOURCES,
    records: { ...SOURCES.records, reports: { data: reports, ok: true } },
  });
  expect(lines.find((line) => line.source === "Reports sent")?.text).toContain(
    "2 of 8 METARs known to be sent. Arrived late: 11Z. Recorded as sent, but could not be checked: 12Z."
  );
});

it("fills in what the records say, under the heading where it belongs", () => {
  expect(linesFor(SOURCES).map((line) => [line.heading, line.text])).toEqual([
    ["weather", "METAR TGPY 241700Z"],
    ["warnings", "Small craft advisory. Moderate"],
    ["aviation", "In force: TGPY AD WRNG 1"],
    ["aviation", "Starts at 14:15: TGPY AD WRNG 2"],
    ["weather", "Morning Forecast, due 07:00: issued"],
    ["weather", "Midday Forecast, due 12:00: late, not issued"],
    ["aviation", "TAF from 18Z, due 12:00: not recorded here"],
    ["aviation", REPORT_LINE],
    ["aviation", "SPECI 1523Z: seen outside 11:23"],
    ["actions", "1 of 2 hourly observations done. Open: 12:00"],
  ]);
});

it("keeps the time of the METAR itself, so an old one never looks new", () => {
  expect(linesFor(SOURCES)[0]?.as_of).toBe("2026-12-24T17:00:00Z");
});

it("says so when the register holds no accepted METAR", () => {
  const [first] = linesFor({ ...SOURCES, metar: { data: null, ok: true } });
  expect(first?.text).toBe("No accepted METAR found in the register");
  expect(first?.as_of).toBe(NOW.toISOString());
});

it("says what it could not read instead of leaving it out", () => {
  const unavailable = { message: "Not available.", ok: false } as const;
  const lines = linesFor({
    aerodromeWarnings: unavailable,
    alerts: unavailable,
    metar: unavailable,
    records: {
      observations: unavailable,
      products: unavailable,
      reports: unavailable,
      tafIssueTime: "undecided",
      tafs: unavailable,
    },
  });
  expect(lines.map((line) => [line.heading, line.source])).toEqual([
    ["aviation", "TAF desk"],
    ["weather", "Not filled in"],
    ["weather", "Not filled in"],
    ["warnings", "Not filled in"],
    ["aviation", "Not filled in"],
    ["aviation", "Not filled in"],
    ["actions", "Not filled in"],
  ]);
  expect(lines.some((line) => line.text.includes("late"))).toBe(false);
  expect(lines.some((line) => line.text.includes("No public warning"))).toBe(
    false
  );
});

it("never says that no aerodrome warning is in force", () => {
  const lines = linesFor({
    ...SOURCES,
    aerodromeWarnings: { data: [], ok: true },
  });
  expect(lines.map((line) => line.text)).toContain(
    "No aerodrome warning recorded here"
  );
});

it("offers the shift that ends now, and none before the last one", () => {
  const keysAt = (time: string, rows: HandoverPublic[]) => {
    const now = new Date(time);
    const { current, previous } = shiftsAround(now, TEST_HOURS);
    const shifts = previous ? [...current, previous] : current;
    return shiftsToHandOver(shifts, rows, now).map((shift) => shift.key);
  };
  // 13:45 with no handover before: the morning shift, not the night before it.
  expect(keysAt("2026-12-24T17:45:00Z", [])).toEqual(["morning", "night"]);
  // 05:45: the night shift has 15 minutes left and the morning shift is in.
  const early = "2026-12-24T09:45:00Z";
  expect(keysAt(early, [])[0]).toBe("night");
  const night = handover({
    period_from: "2026-12-24T02:30:00Z",
    period_to: "2026-12-24T10:00:00Z",
    shift_code: "N",
  });
  expect(keysAt(early, [night])).toEqual(["morning"]);
  // The roster moved the start of the shift after it was handed over.
  const moved = handover({
    period_from: "2026-12-24T01:30:00Z",
    period_to: "2026-12-24T10:00:00Z",
    shift_code: "N",
  });
  expect(keysAt(early, [moved])).toEqual(["morning"]);
  // A corrected handover no longer counts; the correction does.
  expect(keysAt(early, [{ ...night, corrected_by_id: "avh_2" }])).toHaveLength(
    3
  );
});

it("carries open items on, and all of them into a correction", () => {
  const item = {
    key: "a",
    kind: "fault",
    opened_at: "2026-12-24T10:00:00Z",
    state: "open",
    text: "Anemometer reads zero",
    told: null,
    update: null,
    updated_at: null,
  } as const;
  const row = handover({
    items: [item, { ...item, key: "b", state: "closed" }],
  });
  expect(carriedItems(row, false).map(({ key }) => key)).toEqual(["a"]);
  expect(carriedItems(row, true).map(({ key }) => key)).toEqual(["a", "b"]);
  expect(carriedItems(null, false)).toEqual([]);
});
