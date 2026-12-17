import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchClimateDaily = vi.fn();
vi.mock("@/lib/climate-daily", () => ({
  fetchClimateDaily: (...args: unknown[]) => fetchClimateDaily(...args),
}));

import {
  ClimateDailyNasa,
  climateDailyRows,
} from "@/components/pages/climate-daily-nasa";

const data = (over: Record<string, unknown> = {}) => ({
  available: true,
  point: "st-georges",
  point_name: "St George's",
  lat: 12.05,
  lon: -61.75,
  provenance: {
    source: "NASA POWER",
    fetched_at: "2026-12-17T10:15:00Z",
    status: "external",
  },
  attribution: "NASA LaRC POWER Project",
  is_gms_product: false,
  stale: false,
  series: [
    { date: "2026-12-15", precipitation_mm: 0, solar_kwh_m2: 5.5 },
    { date: "2026-12-16", precipitation_mm: null, solar_kwh_m2: 4.25 },
  ],
  ...over,
});

beforeEach(() => fetchClimateDaily.mockReset());

describe("climateDailyRows", () => {
  it("lists the newest day first and never turns a missing value into zero", () => {
    const rows = climateDailyRows(data().series);
    expect(rows[0]).toEqual(["Wed, 16 Dec 2026", "Not reported", "4.25"]);
    expect(rows[1]).toEqual(["Tue, 15 Dec 2026", "0.0", "5.50"]);
  });
});

describe("ClimateDailyNasa", () => {
  it("shows the table, the NASA credit and that it is not a GMS product", async () => {
    fetchClimateDaily.mockResolvedValue({ status: "ok", data: data() });
    render(await ClimateDailyNasa());
    expect(screen.getAllByText("Wed, 16 Dec 2026").length).toBeGreaterThan(0);
    expect(
      screen.getByText("NASA LaRC POWER Project", { exact: false })
    ).toBeTruthy();
    expect(
      screen.getByText("Not a GMS product", { exact: false })
    ).toBeTruthy();
    expect(screen.queryByText("older than usual", { exact: false })).toBeNull();
  });

  it("says the data is old, with the last update, when stale", async () => {
    fetchClimateDaily.mockResolvedValue({
      status: "ok",
      data: data({ stale: true }),
    });
    render(await ClimateDailyNasa());
    expect(
      screen.getByText("older than usual", { exact: false }).textContent
    ).toContain("Last updated");
  });

  it("shows an honest notice and no figures when unavailable", async () => {
    fetchClimateDaily.mockResolvedValue({ status: "unavailable" });
    render(await ClimateDailyNasa());
    expect(screen.getByRole("status").textContent).toContain("not available");
    expect(screen.queryByRole("table")).toBeNull();
  });
});
