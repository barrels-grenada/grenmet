import type { ClimateIndices, ClimateIndicesYear } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  ClimateIndicesSection,
  climateIndexRows,
  incompleteNotes,
  parseYear,
  RAIN_GROUP,
  TEMPERATURE_GROUP,
} from "@/components/pages/climate-indices";
import { yearSlots } from "@/components/pages/climate-yearly";

const WET_DAY_NOTE = /A wet day has/u;
const DAY_NOTE = /counted by UTC date\. The highest 24-hour rain total/u;
const ONE_READING_NOTE = /One temperature reading is enough/u;
const YEAR_NOTE = /Year 2026: not enough days reported: rainfall 212 of 365/u;
const RULE_NOTE = /at most 3 missing days/u;
const WINDOW_NOTE = /five days with one missing are skipped/u;
const YEARS_DOWN = /Yearly values are not available/u;
const RAIN_TABLE = /Rain by month/u;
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
  to_date: false,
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

/** The words a visitor reads in one unit system. */
function shown(node: ReactNode, system = "metric"): string {
  const { container, unmount } = render(<div>{node}</div>);
  for (const hidden of container.querySelectorAll(
    `[data-units-only]:not([data-units-only="${system}"])`
  )) {
    hidden.remove();
  }
  const text = container.textContent ?? "";
  unmount();
  return text;
}

const texts = (row: ReactNode[] | undefined, system?: string) =>
  (row ?? []).map((cell) => shown(cell, system));

describe("climateIndexRows", () => {
  it("groups rain, shows a dash for null and keeps a real zero", () => {
    const rows = climateIndexRows(year(), RAIN_GROUP);
    expect(texts(rows[0])).toEqual([
      "March",
      "123.5 mm (from 30 of 31 days)",
      "2 (from 30 of 31 days)",
      "1 (from 30 of 31 days)",
      "0 mm (2 Mar)",
      "60.2 mm",
      "—",
      "—",
      "0 (from 30 of 31 days)",
      "30 of 31",
    ]);
    expect(rows.at(-1)?.[0]).toBe("Year 2026");
    expect(texts(rows[0], "imperial").slice(1, 2)).toEqual([
      "4.86 in (from 30 of 31 days)",
    ]);
  });

  it("groups temperature with the days of each reading", () => {
    const rows = climateIndexRows(year(), TEMPERATURE_GROUP);
    expect(texts(rows[0])).toEqual([
      "March",
      "33.1°C (9 Mar)",
      "—",
      "27.8°C",
      "4 (from 30 of 31 days)",
      "0 (from 30 of 31 days)",
      "Maximum 30, minimum 0, both 0, of 31",
    ]);
    expect(texts(rows[1])[1]).toBe("—");
    expect(texts(rows[0], "imperial")[1]).toBe("91.7°F (9 Mar)");
  });

  it("adds no days note to a total from every day of the period", () => {
    const full = indices("2026", { rain_days_reported: 31 });
    const rows = climateIndexRows(year({ annual: full }), RAIN_GROUP);
    expect(texts(rows.at(-1))[1]).toBe("123.5 mm");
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
    const rain = texts(climateIndexRows(data, RAIN_GROUP).at(-1));
    const temperature = texts(climateIndexRows(data, TEMPERATURE_GROUP).at(-1));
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

  it("explains the days also when the picked year is empty", () => {
    const emptyYear = 2020;
    ui({ status: "no-data", years: [] }, emptyYear);
    expect(screen.getByText(DAY_NOTE)).toBeVisible();
    expect(screen.getByText(ONE_READING_NOTE)).toBeVisible();
    expect(screen.getByText(RULE_NOTE)).toBeVisible();
  });
});

describe("year picker", () => {
  it("offers years back to the first recorded year", () => {
    ui(ok(year(), [record(2023), record(2026)]));
    const picker = screen.getByRole("combobox", { name: "Year" });
    const options = within(picker).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "2026",
      "2025",
      "2024",
      "2023",
    ]);
  });

  it("accepts a pre-2015 year and preserves gaps", () => {
    const selected = parseYear("2012", 2026);
    ui({ status: "no-data", years: [record(2010), record(2014)] }, selected);
    const picker = screen.getByRole("combobox", { name: "Year" });
    expect(picker).toHaveValue("2012");
    expect(within(picker).getByRole("option", { name: "2010" })).toBeEnabled();
    expect(within(picker).getByRole("option", { name: "2013" })).toBeEnabled();
    expect(within(picker).getByRole("option", { name: "2026" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "No register observations are available for 2012"
    );
  });

  it("offers every year back to 2015 and keeps an older link while the series is missing", () => {
    ui({ status: "no-data", years: null }, parseYear("1900", 2026));
    const picker = screen.getByRole("combobox", { name: "Year" });
    expect(picker).toHaveValue("1900");
    const options = within(picker).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      ...Array.from({ length: 12 }, (_, index) => String(2026 - index)),
      "1900",
    ]);
    expect(screen.getByText(YEARS_DOWN)).toBeVisible();
  });

  it("offers every year back to 2015 while the record is empty", () => {
    ui({ status: "no-data", years: [] });
    const picker = screen.getByRole("combobox", { name: "Year" });
    expect(within(picker).getAllByRole("option")).toHaveLength(12);
  });

  it("rejects invalid and future years", () => {
    for (const value of [undefined, "", "2e03", "1899", "2012x", "2027"]) {
      expect(parseYear(value, 2026)).toBe(2026);
    }
  });
});

describe("ClimateIndicesSection", () => {
  it("replaces empty tables with a sentence each and keeps the missing days", () => {
    ui(ok(year({ months: [], annual: withheld() }), []));
    expect(screen.queryByRole("table")).toBeNull();
    for (const group of ["rain", "temperature"]) {
      expect(
        screen.getByText(
          `Too few days were reported in 2026 to show ${group} figures.`
        )
      ).toBeVisible();
    }
    expect(
      screen.getByText("Periods with too few days reported")
    ).toBeVisible();
    expect(screen.getByText(YEAR_NOTE)).toBeVisible();
  });

  it("keeps just the rain table for a single monthly zero", () => {
    const march = withheld({
      period: "2026-03",
      expected_days: 31,
      rain_days_reported: 31,
      tx_days: 0,
      incomplete: [],
      r10mm: 0,
    });
    ui(ok(year({ months: [march], annual: withheld() }), []));
    const table = screen.getByRole("table");
    expect(table).toHaveAccessibleName(RAIN_TABLE);
    expect(within(table).getByText("0")).toBeVisible();
    expect(
      screen.getByText(
        "Too few days were reported in 2026 to show temperature figures."
      )
    ).toBeVisible();
  });

  it("keeps a table when its only figure is annual", () => {
    const annual = withheld({ tx_days: 365, incomplete: ["rain"], txx: 32 });
    ui(ok(year({ months: [], annual }), []));
    expect(screen.getByRole("table")).toHaveAccessibleName(
      "Temperature by month, 2026, with the year as the last row"
    );
  });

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
    const headers = screen.getAllByRole("columnheader").map((cell) => {
      const copy = cell.cloneNode(true) as HTMLElement;
      for (const hidden of copy.querySelectorAll(
        '[data-units-only="imperial"]'
      )) {
        hidden.remove();
      }
      return copy.textContent;
    });
    for (const header of [
      "Total rain on wet days, PRCPTOT",
      "Days with 20 mm or more, R20mm (days)",
      "Average rain on a wet day, SDII",
      "Wettest five days in a row, Rx5day",
      "Days reaching 30°C, TXge30 (days)",
      "Days reaching 35°C, TXge35 (days)",
      "Average temperature, TMm",
    ]) {
      expect(headers).toContain(header);
    }
    expect(screen.getByText(DAY_NOTE)).toBeVisible();
    expect(screen.getByText(WET_DAY_NOTE)).toBeVisible();
  });

  it("marks a provisional year", () => {
    ui(ok(year({ provisional: true })));
    expect(screen.getByRole("status")).toHaveTextContent("Provisional:");
  });

  it("says so when there is no data or the feed is down, with no table", () => {
    const emptyYear = 2020;
    ui({ status: "no-data", years: [] }, emptyYear);
    expect(screen.getByLabelText("Year")).toHaveValue("2020");
    expect(screen.getByRole("status")).toHaveTextContent(
      "No register observations are available for 2020"
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says so when unavailable", () => {
    const pastYear = 1999;
    ui({ status: "unavailable" }, pastYear);
    expect(screen.getByLabelText("Year")).toHaveValue("1999");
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
    const scale = within(chart).getByTestId("chart-scale");
    expect(scale).toHaveTextContent("Scale");
    expect(scale).toHaveTextContent("0 mm");
    expect(scale).toHaveTextContent("2000 mm");
    // Both unit systems are in the page; CSS shows one of them.
    expect(chart).toHaveTextContent("39.37 in1000 mm (from 355 of 365 days)");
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
    expect(within(table).getByText("2000 mm")).toBeInTheDocument();
    expect(within(table).getByText("355 of 365")).toBeVisible();
  });

  it("draws temperatures as dots on a scale that does not start at zero", () => {
    ui(
      ok(year(), [
        record(2025, { txx: 31, tx_days: 365 }),
        record(2026, { txx: 33, tx_days: 365 }),
      ])
    );
    const chart = screen.getByTestId("chart-txx");
    expect(chart.querySelectorAll("rect")).toHaveLength(0);
    expect(
      [...chart.querySelectorAll("circle")].map((dot) => dot.getAttribute("cx"))
    ).toEqual(["25.0%", "75.0%"]);
    const scale = within(chart).getByTestId("chart-scale");
    expect(shown(scale.textContent)).toContain("30");
    expect(shown(scale.textContent)).toContain("34");
  });

  it("marks an unfinished year as year to date everywhere", () => {
    ui(
      ok(year({ to_date: true }), [
        record(2025),
        { ...record(2026), to_date: true },
      ])
    );
    expect(screen.getByTestId("chart-prcptot")).toHaveTextContent(
      ", year to date"
    );
    const table = screen.getByRole("table", {
      name: "Rain for each year on record",
    });
    expect(within(table).getByText("2026 (year to date)")).toBeInTheDocument();
    expect(screen.getAllByText("Year 2026 to date").length).toBeGreaterThan(0);
  });

  it("keeps the picked year when the yearly values fail", () => {
    ui({ status: "ok", data: year(), years: null });
    expect(screen.getByRole("table", { name: RAIN_TABLE })).toBeVisible();
    expect(screen.getByText(YEARS_DOWN)).toBeVisible();
    expect(screen.queryByTestId("chart-prcptot")).toBeNull();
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
    const emptyYear = 2020;
    ui({ status: "no-data", years }, emptyYear);
    expect(screen.getByLabelText("Year")).toHaveValue("2020");
    expect(screen.getByTestId("chart-prcptot")).toBeVisible();
  });
});

describe("gaps and provisional years", () => {
  const years = [
    record(2021, { prcptot: 1500, rain_days_reported: 365 }),
    { ...record(2026, { prcptot: 500 }), provisional: true },
  ];

  it("keeps the missing years visible as one gap", () => {
    expect(yearSlots(years).map((slot) => slot.label)).toEqual([
      "2021",
      "2022 to 2025",
      "2026",
    ]);
    ui(ok(year(), years));
    expect(screen.getByTestId("chart-prcptot")).toHaveTextContent(
      "2022 to 2025: no readings"
    );
  });

  it("says which year is provisional in the chart and the table", () => {
    ui(ok(year(), years));
    expect(screen.getByTestId("chart-prcptot")).toHaveTextContent(
      ", provisional"
    );
    const table = screen.getByRole("table", {
      name: "Rain for each year on record",
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent)
    ).toEqual(["Measure", "2021", "2022 to 2025", "2026 (provisional)"]);
  });
});
