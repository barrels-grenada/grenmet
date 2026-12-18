import type { ClimateIndices, ClimateIndicesYear } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ClimateIndicesSection,
  climateIndexRows,
  parseYear,
  yearOptions,
} from "@/components/pages/climate-indices";

const WET_DAY_NOTE = /Wet days are days with 1 mm/u;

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
