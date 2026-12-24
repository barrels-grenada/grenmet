import type { PublicMonthSummary } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClimateFigures } from "@/components/pages/climate-figures";
import { fetchMonthSummary } from "@/lib/products";

vi.mock("@/lib/products", () => ({ fetchMonthSummary: vi.fn() }));

const PROVISIONAL = /provisional/u;
const SOURCE = /from the observation register\./u;

const summary = {
  station_id: "78958",
  month: "2026-10",
  rainfall_mm: 120.4,
} as PublicMonthSummary;

async function show(provisional: boolean) {
  vi.mocked(fetchMonthSummary).mockResolvedValue({ ...summary, provisional });
  render(await ClimateFigures({ month: "2026-10" }));
}

describe("<ClimateFigures>", () => {
  beforeEach(() => vi.mocked(fetchMonthSummary).mockReset());

  it("says that the figures are provisional while a reading is not accepted", async () => {
    await show(true);
    expect(
      screen.getByText(
        "Figures are provisional until every reading is accepted.",
        { exact: false }
      )
    ).toBeInTheDocument();
  });

  it("does not say so for a month that is fully approved", async () => {
    await show(false);
    expect(screen.getByText(SOURCE)).toBeInTheDocument();
    expect(screen.queryByText(PROVISIONAL)).toBeNull();
  });
});
