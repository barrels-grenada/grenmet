import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/wxproducts/wmo-deliveries", () => ({
  loadWmoDeliveries: mocks.load,
}));

import WmoDeliveriesPage from "./page";

const SOURCE_NOTE = /Counts the eRegister send log\./u;
const NO_ACCESS = /need register access/u;

beforeEach(() => {
  mocks.load.mockReset();
});

it("shows the delivery table with the source note", async () => {
  mocks.load.mockResolvedValue({
    days: [
      { day: "2026-12-15", expected: 24, late: 1, missing: 2, on_time: 21 },
    ],
    on_time_minutes: 30,
    source_note: "Counts the eRegister send log.",
    station_id: "78958",
  });
  render(await WmoDeliveriesPage());
  expect(
    screen.getByRole("heading", { level: 1, name: "WMO deliveries" })
  ).toBeInTheDocument();
  expect(screen.getByText(SOURCE_NOTE)).toBeInTheDocument();
  expect(screen.getByRole("table")).toBeInTheDocument();
});

it("says so, with no table, when the account has no register access", async () => {
  mocks.load.mockResolvedValue(null);
  render(await WmoDeliveriesPage());
  expect(screen.getByText(NO_ACCESS)).toBeInTheDocument();
  expect(screen.queryByRole("table")).toBeNull();
});
