import type { WmoDeliveries } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { WmoDeliveriesPanel } from "@/components/wxproducts/wmo-deliveries-panel";

const deliveries: WmoDeliveries = {
  days: [
    {
      day: "2026-12-14",
      expected: 24,
      late: 1,
      missing: 2,
      on_time: 21,
      sending_off: 0,
    },
    {
      day: "2026-12-15",
      expected: 3,
      late: 0,
      missing: 0,
      on_time: 3,
      sending_off: 0,
    },
  ],
  on_time_minutes: 30,
  source_note: "Counts what eRegister recorded as sent to WIS2.",
  station_id: "78958",
};

const TOTALS = /Last 2 days: 24 on time, 1 late, 2 missing, of 27 expected\./u;
const NEWEST_DAY = /15 Dec/u;
const SOURCE_NOTE = /Counts what eRegister recorded as sent to WIS2\./u;
const WITHIN = /within 30 minutes/u;
const SYNOPTIC_HOURS = /one report every hour/u;

it("says what the figures are and that they are eRegister's own record", () => {
  render(<WmoDeliveriesPanel deliveries={deliveries} />);
  expect(screen.getByText(SOURCE_NOTE)).toBeInTheDocument();
  expect(screen.getByText(SYNOPTIC_HOURS)).toBeInTheDocument();
  expect(screen.getByText(WITHIN)).toBeInTheDocument();
});

it("prints each day with its counts, newest first, and the window totals", () => {
  render(<WmoDeliveriesPanel deliveries={deliveries} />);
  const [, newest, oldest] = screen.getAllByRole("row");
  expect(screen.getAllByRole("row")).toHaveLength(3);
  expect(
    within(newest as HTMLElement).getByText(NEWEST_DAY)
  ).toBeInTheDocument();
  const older = within(oldest as HTMLElement).getAllByRole("cell");
  expect(older.map((cell) => cell.textContent).slice(0, 4)).toEqual([
    "24",
    "21",
    "1",
    "2",
  ]);
  expect(screen.getByTestId("wmo-totals")).toHaveTextContent(TOTALS);
});

it("shows hours left unsent while sending was off as sending off, not missing", () => {
  render(
    <WmoDeliveriesPanel
      deliveries={{
        ...deliveries,
        days: [
          {
            day: "2026-12-15",
            expected: 3,
            late: 0,
            missing: 0,
            on_time: 3,
            sending_off: 9,
          },
        ],
      }}
    />
  );
  const [, row] = screen.getAllByRole("row");
  const cells = within(row as HTMLElement)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
  expect(cells.slice(0, 5)).toEqual(["3", "3", "0", "0", "9"]);
  expect(
    screen.getByRole("columnheader", { name: "Sending off" })
  ).toBeInTheDocument();
  expect(screen.getByTestId("wmo-totals")).toHaveTextContent(
    "9 more hours were not sent because sending was switched off or had not started."
  );
});

it("shows the table with zero days without failing", () => {
  render(<WmoDeliveriesPanel deliveries={{ ...deliveries, days: [] }} />);
  expect(screen.getByTestId("wmo-totals")).toHaveTextContent(
    "Last 0 days: 0 on time, 0 late, 0 missing, of 0 expected."
  );
});
