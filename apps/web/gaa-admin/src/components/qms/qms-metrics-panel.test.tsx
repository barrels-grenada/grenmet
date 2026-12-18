import type { QmsMetrics } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { QmsMetricsPanel } from "./qms-metrics-panel";

const ON_TIME_ROW = /Products issued on time/u;
const WEBSITE_ROW = /Website availability/u;
const CAP_ROW = /CAP feed availability/u;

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
      unit: "hours",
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
      unit: "checks",
      unmeasured_reason: "No availability history is stored.",
      value_percent: null,
    },
    {
      denominator: 2016,
      key: "cap_feed_availability",
      label: "CAP feed availability",
      numerator: 2015,
      scope: "The public CAP alert feed.",
      status: "not_met",
      target_percent: 99.9,
      unit: "checks",
      unmeasured_reason: null,
      value_percent: 99.95,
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

it("counts uptime in checks, not hours", () => {
  render(<QmsMetricsPanel report={report} />);
  const row = screen.getByRole("row", { name: CAP_ROW });
  expect(row).toHaveTextContent("99.95%");
  expect(row).toHaveTextContent("2015 of 2016 checks");
  expect(row).not.toHaveTextContent("hours");
});
