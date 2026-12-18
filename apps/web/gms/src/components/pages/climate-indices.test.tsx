import type { ClimateIndices, ClimateIndicesYear } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ClimateIndicesSection,
  climateIndexRows,
  incompleteNotes,
  parseYear,
  yearOptions,
} from "@/components/pages/climate-indices";

const WET_DAY_NOTE = /Wet days are days with 1 mm/u;
const YEAR_NOTE = /Year 2026: not enough days reported: rainfall 212 of 365/u;
const RULE_NOTE = /at most 3 missing days/u;
const WINDOW_NOTE = /largest complete window/u;

const indices = (period: string, over: Partial<ClimateIndices> = {}) => ({
  period,
  txx: 33.14,
  txx_on: "2026-03-09",
  tnn: null,
  tnn_on: null,
  rx1day: 0,
  rx1day_on: "2026-03-02",
  r10mm: 2,
  cdd: null,
  cwd: 0,
  r20mm: 1,
  prcptot: 123.45,
  sdii: null,
  rx5day: 60.2,
  txge30: 4,
  txge35: 0,
  tmm: 27.84,
  tx_days: 30,
  tn_days: 0,
  rain_days_reported: 30,
  tmm_days: 0,
  expected_days: 31,
  incomplete: [],
  ...over,
});

const year = (over: Partial<ClimateIndicesYear> = {}): ClimateIndicesYear => ({
  station_id: "TGPY",
  year: 2026,
  annual: indices("2026"),
  months: [indices("2026-03"), indices("2026-04", { txx: null, txx_on: null })],
  provisional: false,
  ...over,
});

const ui = (
  result: Parameters<typeof ClimateIndicesSection>[0]["result"],
  y = 2026
) =>
  render(<ClimateIndicesSection currentYear={2026} result={result} year={y} />);

describe("climateIndexRows", () => {
  it("shows a dash for null and keeps a real zero", () => {
    const rows = climateIndexRows(year());
    expect(rows[0]).toEqual([
      "March",
      "33.1 (9 Mar)",
      "—",
      "0.0 (2 Mar)",
      "2",
      "—",
      "0",
      "1",
      "123.5",
      "—",
      "60.2",
      "4",
      "0",
      "27.8",
    ]);
    expect(rows[1]?.[1]).toBe("—");
    expect(rows.at(-1)?.[0]).toBe("Year 2026");
  });
});

const withheld = (over: Partial<ClimateIndices> = {}) =>
  indices("2026", {
    txx: null,
    txx_on: null,
    tnn: null,
    r10mm: null,
    cdd: null,
    cwd: null,
    rx1day: null,
    rx1day_on: null,
    r20mm: null,
    prcptot: null,
    sdii: null,
    rx5day: null,
    txge30: null,
    txge35: null,
    tmm: null,
    tx_days: 200,
    tn_days: 0,
    rain_days_reported: 212,
    tmm_days: 0,
    expected_days: 365,
    incomplete: ["rain", "tx", "tn", "tm"],
    ...over,
  });

describe("incomplete periods", () => {
  it("shows words, not a number or a dash, when days are missing", () => {
    const rows = climateIndexRows(year({ annual: withheld() }));
    const annual = rows.at(-1) ?? [];
    expect(annual[1]).toBe("Incomplete"); // TXx: 200 of 365
    expect(annual[2]).toBe("—"); // TNn: nothing reported at all
    expect(annual[8]).toBe("Incomplete"); // PRCPTOT
    expect(annual[13]).toBe("—"); // TMm: no day with both
  });

  it("states the days reported and distinguishes a month gap from sparse days", () => {
    const notes = incompleteNotes(year({ annual: withheld() }));
    expect(notes).toEqual([
      "Year 2026: not enough days reported: rainfall 212 of 365, maximum temperature 200 of 365",
    ]);
    const gapOnly = withheld({ rain_days_reported: 360, tx_days: 0 });
    expect(incompleteNotes(year({ annual: gapOnly }))[0]).toBe(
      "Year 2026: a month has too few days reported (rainfall 360 of 365 days reported)"
    );
  });

  it("lists the note on the page, apart from the provisional state", () => {
    ui({ status: "ok", data: year({ annual: withheld() }) });
    expect(screen.getByText(YEAR_NOTE)).toBeVisible();
    expect(screen.queryByText("Provisional:")).toBeNull();
    expect(screen.getAllByText("Incomplete").length).toBeGreaterThan(0);
  });

  it("explains the rule and the Rx5day window", () => {
    ui({ status: "ok", data: year() });
    expect(screen.getByText(RULE_NOTE)).toBeVisible();
    expect(screen.getByText(WINDOW_NOTE)).toBeVisible();
    expect(screen.queryByText("Periods with too few days reported")).toBeNull();
  });
});

describe("year helpers", () => {
  it("lists years newest first and falls back to the current year", () => {
    expect(yearOptions(2026)[0]).toBe(2026);
    expect(parseYear("2024", 2026)).toBe(2024);
    expect(parseYear("2099", 2026)).toBe(2026);
    expect(parseYear("abc", 2026)).toBe(2026);
    expect(parseYear(undefined, 2026)).toBe(2026);
  });
});

describe("ClimateIndicesSection", () => {
  it("renders an accessible table with column headers and a year picker form", () => {
    ui({ status: "ok", data: year() });
    const table = screen.getByRole("table", {
      name: "Climate indices by month, 2026, with the year as the last row",
    });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(14);
    expect(screen.getByLabelText("Year")).toHaveValue("2026");
    expect(
      screen.getByRole("button", { name: "Show year" }).closest("form")
    ).toHaveAttribute("method", "get");
    expect(screen.queryByText("Provisional:")).toBeNull();
  });

  it("labels the new indices in plain language", () => {
    ui({ status: "ok", data: year() });
    for (const header of [
      "R20mm (days)",
      "PRCPTOT (mm)",
      "SDII (mm per wet day)",
      "Rx5day (mm)",
      "TXge30 (days)",
      "TXge35 (days)",
      "TMm (°C)",
    ]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeVisible();
    }
    expect(screen.getByText(WET_DAY_NOTE)).toBeVisible();
  });

  it("marks a provisional year", () => {
    ui({ status: "ok", data: year({ provisional: true }) });
    expect(screen.getByRole("status")).toHaveTextContent("Provisional:");
  });

  it("says so when there is no data or the feed is down, with no table", () => {
    const emptyYear = 2020;
    ui({ status: "no-data" }, emptyYear);
    expect(screen.getByRole("status")).toHaveTextContent(
      "No register observations are available for 2020"
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says so when unavailable", () => {
    ui({ status: "unavailable" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "not available right now"
    );
    expect(screen.queryByRole("table")).toBeNull();
  });
});
