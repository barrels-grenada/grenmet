import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AlertGroups } from "@/components/pages/alert-groups";
import type { AlertsResult } from "@/lib/cap-alerts";

const NOT_LIVE = /Exercise: not a live warning/u;

function result(status: string): AlertsResult {
  return {
    status: "ok",
    activeCount: 1,
    groups: [
      {
        name: "Wind",
        alerts: [
          {
            identifier: "GD-9",
            event: "Strong Wind",
            headline: "Strong wind expected",
            severity: "Moderate",
            status,
            areas: [],
            expires: null,
          },
        ],
      },
    ],
  } as AlertsResult;
}

describe("AlertGroups links", () => {
  it("links an Actual warning to its page", () => {
    render(<AlertGroups result={result("Actual")} />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/alerts/GD-9");
  });

  it("shows an Exercise card labelled and without a link", () => {
    render(<AlertGroups result={result("Exercise")} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(NOT_LIVE)).toBeTruthy();
    expect(screen.getByText("Strong Wind")).toBeTruthy();
  });
});
