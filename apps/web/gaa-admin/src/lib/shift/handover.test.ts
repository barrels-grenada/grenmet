import type { HandoverPublic } from "@barrelsgd/api-client";
import { expect, it } from "vitest";
import { FALLBACK_HOURS } from "./duties";
import type { HandoverSources } from "./handover";
import { carriedItems, handoverLines, shiftsToHandOver } from "./handover";
import { shiftStatus, shiftsAround } from "./shift-status";

// 13:45 in Grenada, near the end of the morning shift.
const NOW = new Date("2026-12-24T17:45:00Z");
const around = shiftsAround(NOW, FALLBACK_HOURS);
const [morning] = around.current;

const SOURCES: HandoverSources = {
  aerodromeWarnings: {
    data: [{ text: "TGPY AD WRNG 1", valid_to: "2026-12-24T20:00:00Z" }],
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
  shift_code: "M",
  shift_title: "Morning shift",
  ...changes,
});

it("fills in what the records say, under the heading where it belongs", () => {
  expect(linesFor(SOURCES).map((line) => [line.heading, line.text])).toEqual([
    ["weather", "METAR TGPY 241700Z"],
    ["warnings", "Small craft advisory. Moderate"],
    ["aviation", "In force: TGPY AD WRNG 1"],
    ["weather", "Morning Forecast, due 07:00: issued"],
    ["weather", "Midday Forecast, due 12:00: late, not issued"],
    ["aviation", "TAF from 18Z, due 12:00: not recorded here"],
    ["actions", "1 of 2 hourly observations done. Open: 12:00"],
  ]);
});

it("keeps the time of the METAR itself, so an old one never looks new", () => {
  expect(linesFor(SOURCES)[0]?.as_of).toBe("2026-12-24T17:00:00Z");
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
      tafs: unavailable,
    },
  });
  expect(lines.map((line) => [line.heading, line.source])).toEqual([
    ["aviation", "TAF desk"],
    ["weather", "Not filled in"],
    ["weather", "Not filled in"],
    ["warnings", "Not filled in"],
    ["aviation", "Not filled in"],
    ["actions", "Not filled in"],
  ]);
  expect(lines.some((line) => line.text.includes("late"))).toBe(false);
  expect(lines.some((line) => line.text.includes("No public warning"))).toBe(
    false
  );
});

it("hands over the shift that ends first, and none before the last one", () => {
  // 05:45: the night shift has 15 minutes left and the morning shift is in.
  const now = new Date("2026-12-24T09:45:00Z");
  const { current, previous } = shiftsAround(now, FALLBACK_HOURS);
  const shifts = previous ? [...current, previous] : current;
  const keys = (rows: HandoverPublic[]) =>
    shiftsToHandOver(shifts, rows, now).map((shift) => shift.key);
  expect(keys([])).toEqual(["evening", "night", "morning"]);
  const night = handover({ period_from: "2026-12-24T02:30:00Z" });
  expect(keys([night])).toEqual(["morning"]);
  // A corrected handover no longer counts; the correction does.
  expect(keys([{ ...night, corrected_by_id: "avh_2" }])).toHaveLength(3);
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
