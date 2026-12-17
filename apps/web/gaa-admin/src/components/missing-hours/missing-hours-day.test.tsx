import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("./recover-button", () => ({
  RecoverButton: ({ hour }: { hour: string }) => (
    <button type="button">Recover {hour}</button>
  ),
}));

import { canRecover, MissingHoursDay } from "./missing-hours-day";

const report = {
  counts: { late: 1, missing: 1, pending: 1, recorded: 1, sent: 1 },
  end: "2026-12-10",
  expected_hours_utc: [0, 1, 2, 3, 4],
  generated_at: "2026-12-10T12:10:00Z",
  hours: [
    {
      hour: "2026-12-10T00:00:00Z",
      sent_at: "2026-12-10T00:05:00Z",
      status: "sent",
    },
    {
      hour: "2026-12-10T01:00:00Z",
      sent_at: "2026-12-10T01:45:00Z",
      status: "late",
    },
    {
      hour: "2026-12-10T02:00:00Z",
      observation_state: "accepted",
      status: "recorded",
    },
    { hour: "2026-12-10T03:00:00Z", status: "missing" },
    { hour: "2026-12-10T04:00:00Z", status: "pending" },
  ],
  start: "2026-12-10",
  station_id: "78958",
} as const;

it("writes each status out and the counts above the table", () => {
  render(<MissingHoursDay report={report as never} />);
  expect(screen.getByTestId("missing-counts")).toHaveTextContent(
    "1 missing, 1 recorded but not sent, 1 sent late, 1 sent, 1 not due yet."
  );
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(5);
  expect(
    within(rows[3] as HTMLElement).getByText("Missing")
  ).toBeInTheDocument();
  expect(
    within(rows[2] as HTMLElement).getByText("(accepted)")
  ).toBeInTheDocument();
});

it("offers recovery only on hours with nothing sent", () => {
  render(<MissingHoursDay report={report as never} />);
  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(canRecover("missing")).toBe(true);
  expect(canRecover("recorded")).toBe(true);
  for (const status of ["sent", "late", "pending"] as const) {
    expect(canRecover(status)).toBe(false);
  }
});
