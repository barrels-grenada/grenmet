import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/missing-hours/missing-hours", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/missing-hours/missing-hours")
  >()),
  loadMissingHours: mocks.load,
}));
vi.mock("@/components/missing-hours/recover-button", () => ({
  RecoverButton: () => null,
}));

import MissingHoursPage from "./page";

beforeEach(() => mocks.load.mockReset());

it("loads the chosen day and fills the form from the answer", async () => {
  mocks.load.mockResolvedValue({
    data: {
      counts: { late: 0, missing: 1, pending: 0, recorded: 0, sent: 0 },
      end: "2026-12-10",
      expected_hours_utc: [3],
      generated_at: "2026-12-10T12:10:00Z",
      hours: [{ hour: "2026-12-10T03:00:00Z", status: "missing" }],
      start: "2026-12-10",
      station_id: "78958",
    },
    ok: true,
  });
  render(
    await MissingHoursPage({
      searchParams: Promise.resolve({ day: "2026-12-10" }),
    })
  );
  expect(mocks.load).toHaveBeenCalledWith("2026-12-10");
  expect(
    screen.getByRole("heading", { level: 1, name: "Missing hours" })
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Day (UTC)")).toHaveValue("2026-12-10");
  expect(screen.getByRole("button", { name: "Show" })).toBeInTheDocument();
  expect(screen.getByTestId("missing-counts")).toHaveTextContent("1 missing");
});

it("falls back to today for a bad day", async () => {
  mocks.load.mockResolvedValue({
    data: {
      counts: { late: 0, missing: 0, pending: 0, recorded: 0, sent: 0 },
      end: "2026-12-10",
      expected_hours_utc: [],
      generated_at: "2026-12-10T12:10:00Z",
      hours: [],
      start: "2026-12-10",
      station_id: "78958",
    },
    ok: true,
  });
  render(
    await MissingHoursPage({
      searchParams: Promise.resolve({ day: "2026-02-31" }),
    })
  );
  expect(mocks.load).toHaveBeenCalledWith(
    new Date().toISOString().slice(0, 10)
  );
});

it("says why there is nothing to see, and keeps the choice of the day", async () => {
  const message = "This station has no observer hours to check.";
  mocks.load.mockResolvedValue({ message, ok: false });
  render(
    await MissingHoursPage({
      searchParams: Promise.resolve({ day: "2026-12-10" }),
    })
  );
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByTestId("missing-counts")).toBeNull();
  expect(screen.getByLabelText("Day (UTC)")).toHaveValue("2026-12-10");
});
