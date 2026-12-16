import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/qms/qms-metrics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qms/qms-metrics")>()),
  loadQmsMetrics: mocks.load,
}));

import QualityMetricsPage from "./page";

beforeEach(() => mocks.load.mockReset());

const report = {
  end: "2026-12-15",
  generated_at: "2026-12-16T10:00:00Z",
  metrics: [],
  start: "2026-12-01",
  station_id: "78958",
};

it("passes a clean range to the loader and fills the form from the answer", async () => {
  mocks.load.mockResolvedValue(report);
  render(
    await QualityMetricsPage({
      searchParams: Promise.resolve({ end: "2026-12-15", start: "bad" }),
    })
  );
  expect(mocks.load).toHaveBeenCalledWith({
    end: "2026-12-15",
    start: undefined,
  });
  expect(
    screen.getByRole("heading", { level: 1, name: "Quality metrics" })
  ).toBeInTheDocument();
  expect(screen.getByLabelText("First day (UTC)")).toHaveValue("2026-12-01");
  expect(screen.getByRole("button", { name: "Show" })).toBeInTheDocument();
});
