import type { ClimateIndices, ClimateIndicesYear } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ClimateIndicesSection,
  climateIndexRows,
  incompleteNotes,
  parseYear,
  RAIN_GROUP,
  TEMPERATURE_GROUP,
  yearOptions,
} from "@/components/pages/climate-indices";

const WET_DAY_NOTE = /A wet day has 1 mm of rain or more/u;
const YEAR_NOTE = /Year 2026: not enough days reported: rainfall 212 of 365/u;
const RULE_NOTE = /at most 3 missing days/u;
const WINDOW_NOTE = /largest complete run/u;
const CHART_NOTE = /A chart appears once at least two years/u;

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

const record = (y: number, over: Partial<ClimateIndices> = {}) => ({
  year: y,
  provisional: false,
  annual: indices(String(y), { expected_days: 365, ...over }),
});

const ok = (data: ClimateIndicesYear, years = [record(2026)]) => ({
  status: "ok" as const,
  data,
  years,
});

const ui = (
  result: Parameters<typeof ClimateIndicesSection>[0]["result"],
  y = 2026
) =>
  render(<ClimateIndicesSection currentYear={2026} result={result} year={y} />);

describe("climateIndexRows", () => {
  it("groups rain, shows a dash for null and keeps a real zero", () => {
    const rows = climateIndexRows(year(), RAIN_GROUP);
    expect(rows[0]).toEqual([
      "March",
      "123.5 (from 30 of 31 days)",
      "2 (from 30 of 31 days)",
      "1 (from 30 of 31 days)",
      "0.0 (2 Mar)",
      "60.2",
      "—",
      "—",
      "0 (from 30 of 31 days)",
      "30 of 31",
    ]);
    expect(rows.at(-1)?.[0]).toBe("Year 2026");
  });

  it("groups temperature with the days of each reading", () => {
    const rows = climateIndexRows(year(), TEMPERATURE_GROUP);
    expect(rows[0]).toEqual([
      "March",
      "33.1 (9 Mar)",
      "—",
      "27.8",
      "4 (from 30 of 31 days)",
      "0 (from 30 of 31 days)",
      "Maximum 30, minimum 0, both 0, of 31",
    ]);
    expect(rows[1]?.[1]).toBe("—");
  });

  it("adds no days note to a total from every day of the period", () => {
    const full = indices("2026", { rain_days_reported: 31 });
    const rows = climateIndexRows(year({ annual: full }), RAIN_GROUP);
    expect(rows.at(-1)?.[1]).toBe("123.5");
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
    const data = year({ annual: withheld() });
    const rain = climateIndexRows(data, RAIN_GROUP).at(-1) ?? [];
    const temperature = climateIndexRows(data, TEMPERATURE_GROUP).at(-1) ?? [];
    expect(rain[1]).toBe("Incomplete"); // PRCPTOT: 212 of 365
    expect(temperature[1]).toBe("Incomplete"); // TXx: 200 of 365
    expect(temperature[2]).toBe("—"); // TNn: nothing reported at all
    expect(temperature[3]).toBe("—"); // TMm: no day with both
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
    ui(ok(year({ annual: withheld() })));
    expect(screen.getByText(YEAR_NOTE)).toBeVisible();
    expect(screen.queryByText("Provisional:")).toBeNull();
    expect(screen.getAllByText("Incomplete").length).toBeGreaterThan(0);
  });

  it("explains the rule and the Rx5day window", () => {
    ui(ok(year()));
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
  it("renders a rain and a temperature table and a year picker form", () => {
    ui(ok(year()));
    const rain = screen.getByRole("table", {
      name: "Rain by month, 2026, with the year as the last row",
    });
    expect(within(rain).getAllByRole("columnheader")).toHaveLength(10);
    const temperature = screen.getByRole("table", {
      name: "Temperature by month, 2026, with the year as the last row",
    });
    expect(within(temperature).getAllByRole("columnheader")).toHaveLength(7);
    expect(screen.getByLabelText("Year")).toHaveValue("2026");
    expect(
      screen.getByRole("button", { name: "Show year" }).closest("form")
    ).toHaveAttribute("method", "get");
    expect(screen.queryByText("Provisional:")).toBeNull();
  });

  it("names each index in plain language with its unit", () => {
    ui(ok(year()));
    for (const header of [
      "Total rain on wet days, PRCPTOT (mm)",
      "Days with 20 mm or more, R20mm (days)",
      "Average rain on a wet day, SDII (mm)",
      "Wettest five days in a row, Rx5day (mm)",
      "Days reaching 30 °C, TXge30 (days)",
      "Days reaching 35 °C, TXge35 (days)",
      "Average temperature, TMm (°C)",
    ]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeVisible();
    }
    expect(screen.getByText(WET_DAY_NOTE)).toBeVisible();
  });

  it("marks a provisional year", () => {
    ui(ok(year({ provisional: true })));
    expect(screen.getByRole("status")).toHaveTextContent("Provisional:");
  });

  it("says so when there is no data or the feed is down, with no table", () => {
    const emptyYear = 2020;
    ui({ status: "no-data", years: [] }, emptyYear);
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

describe("yearly values", () => {
  const years = [
    record(2025, {
      prcptot: 2000,
      rain_days_reported: 365,
      tx_days: 365,
      txge35: null,
    }),
    record(2026, { prcptot: 1000, rain_days_reported: 355, txge35: null }),
  ];

  it("draws a bar per year, with the days behind a short total", () => {
    ui(ok(year(), years));
    const chart = screen.getByTestId("chart-prcptot");
    const widths = [...chart.querySelectorAll("rect")].map((bar) =>
      bar.getAttribute("width")
    );
    expect(widths).toEqual(["100.0%", "50.0%"]);
    expect(chart).toHaveTextContent("1000.0 (from 355 of 365 days)");
    expect(chart).toHaveAttribute("aria-hidden", "true");
    // No published value in either year, so nothing to draw.
    expect(screen.queryByTestId("chart-txge35")).toBeNull();
  });

  it("gives screen readers the same figures in a table", () => {
    ui(ok(year(), years));
    const table = screen.getByRole("table", {
      name: "Rain for each year on record",
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent)
    ).toEqual(["Measure", "2025", "2026"]);
    expect(within(table).getByText("2000.0")).toBeVisible();
    expect(within(table).getByText("355 of 365")).toBeVisible();
  });

  it("draws no chart from a single year", () => {
    ui(ok(year()));
    expect(screen.queryByTestId("chart-prcptot")).toBeNull();
    expect(screen.getAllByText(CHART_NOTE)).toHaveLength(2);
    expect(
      screen.queryByRole("table", { name: "Rain for each year on record" })
    ).toBeNull();
  });

  it("still shows the years on record when the picked year is empty", () => {
    ui({ status: "no-data", years }, 2020);
    expect(screen.getByTestId("chart-prcptot")).toBeVisible();
  });
});
