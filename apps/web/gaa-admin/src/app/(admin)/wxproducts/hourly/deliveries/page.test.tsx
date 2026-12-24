import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/wxproducts/wmo-deliveries", () => ({
  loadWmoDeliveries: mocks.load,
}));

import WmoDeliveriesPage from "./page";

const SOURCE_NOTE = /Counts the eRegister send log\./u;

beforeEach(() => {
  mocks.load.mockReset();
});

it("shows the delivery table with the source note", async () => {
  mocks.load.mockResolvedValue({
    data: {
      days: [
        { day: "2026-12-15", expected: 24, late: 1, missing: 2, on_time: 21 },
      ],
      on_time_minutes: 30,
      source_note: "Counts the eRegister send log.",
      station_id: "78958",
    },
    ok: true,
  });
  render(await WmoDeliveriesPage());
  expect(
    screen.getByRole("heading", { level: 1, name: "WMO deliveries" })
  ).toBeInTheDocument();
  expect(screen.getByText(SOURCE_NOTE)).toBeInTheDocument();
  expect(screen.getByRole("table")).toBeInTheDocument();
});

it("says why there is nothing to see", async () => {
  const message = "Your account cannot view WMO deliveries.";
  mocks.load.mockResolvedValue({ message, ok: false });
  render(await WmoDeliveriesPage());
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    screen.getByRole("link", { name: "Back to the register" })
  ).toBeInTheDocument();
});

it("offers to try again when the figures could not be read", async () => {
  mocks.load.mockResolvedValue({
    message: "These figures are unavailable right now. Try again later.",
    ok: false,
  });
  render(await WmoDeliveriesPage());
  expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
    "href",
    "/wxproducts/hourly/deliveries"
  );
});
