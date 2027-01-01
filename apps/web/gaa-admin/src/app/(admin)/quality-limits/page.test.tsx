import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/qc-limits/qc-limits", () => ({ loadQcLimits: mocks.load }));
vi.mock("@/components/qc-limits/qc-limits-form", () => ({
  QcLimitsForm: () => <p>form</p>,
}));

import QualityLimitsPage from "./page";

beforeEach(() => mocks.load.mockReset());

it("renders the limits and flagged values as plain tables", async () => {
  mocks.load.mockResolvedValue({
    data: {
      flags: [
        {
          element: "air_temperature",
          qc_flags: ["out_of_range", "spike"],
          source: "test",
          station_id: "78958",
          unit: "degC",
          valid_time_utc: "2026-12-16T13:00:00Z",
          value: 55,
        },
      ],
      limits: [
        {
          element: "air_temperature",
          max_step: null,
          range_max: 45,
          range_min: null,
          spike_sigma: null,
          spike_window: null,
          station_id: null,
          step_window_minutes: null,
          stuck_count: null,
          updated_at: "2026-12-16T10:00:00Z",
        },
      ],
    },
    ok: true,
  });
  render(await QualityLimitsPage());
  expect(
    screen.getByRole("heading", { level: 1, name: "Value-check limits" })
  ).toBeInTheDocument();
  expect(screen.getByText("All stations")).toBeInTheDocument();
  expect(screen.getByText("45")).toBeInTheDocument();
  expect(screen.getByText("Out of range, Spike")).toBeInTheDocument();
});

it("says nothing is checked when no limits are set", async () => {
  mocks.load.mockResolvedValue({
    data: { flags: [], limits: [] },
    ok: true,
  });
  render(await QualityLimitsPage());
  expect(
    screen.getByText((text) => text.includes("no value is checked"))
  ).toBeInTheDocument();
  expect(screen.getByText("No value is flagged.")).toBeInTheDocument();
});

it("says why when the account may not see it, with no form", async () => {
  mocks.load.mockResolvedValue({
    message: "Your account cannot view the value-check limits.",
    ok: false,
  });
  render(await QualityLimitsPage());
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your account cannot view the value-check limits."
  );
  expect(screen.queryByText("form")).not.toBeInTheDocument();
});
