import type { QmsMetrics } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { QmsMetricsPanel } from "./qms-metrics-panel";

const ON_TIME_ROW = /Products issued on time/u;
const WEBSITE_ROW = /Website availability/u;

const report: QmsMetrics = {
  end: "2026-12-15",
  generated_at: "2026-12-16T10:00:00Z",
  metrics: [
    {
      denominator: 24,
      key: "products_on_time",
      label: "Products issued on time",
      numerator: 20,
      scope: "Hourly SYNOP of station 78958.",
      status: "not_met",
      target_percent: 95,
      unmeasured_reason: null,
      value_percent: 83.33,
    },
    {
      denominator: null,
      key: "website_availability",
      label: "Website availability",
      numerator: null,
      scope: "The public GMS website.",
      status: "unmeasured",
      target_percent: 99.5,
      unmeasured_reason: "No availability history is stored.",
      value_percent: null,
    },
  ],
  start: "2026-12-15",
  station_id: "78958",
};

it("shows each value beside its target with the status in words", () => {
  render(<QmsMetricsPanel report={report} />);
  const row = screen.getByRole("row", { name: ON_TIME_ROW });
  expect(row).toHaveTextContent("≥ 95%");
  expect(row).toHaveTextContent("83.33%");
  expect(row).toHaveTextContent("20 of 24 hours");
  expect(row).toHaveTextContent("Below target");
});

it("prints the reason, not a number, for a target that is not measured", () => {
  render(<QmsMetricsPanel report={report} />);
  const row = screen.getByRole("row", { name: WEBSITE_ROW });
  expect(row).toHaveTextContent("No value");
  expect(row).toHaveTextContent("Not measured");
  expect(row).toHaveTextContent("No availability history is stored.");
  expect(row).not.toHaveTextContent("0%");
});
