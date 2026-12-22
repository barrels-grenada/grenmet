import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AlertGroups } from "@/components/pages/alert-groups";
import type { AlertsResult } from "@/lib/cap-alerts";
import { severityLevel } from "@/lib/cap-alerts";
import {
  WARNING_LEVEL_SURFACE,
  WARNING_LEVEL_SWATCH,
  warningLevelHeading,
} from "@/lib/warning-level";

const NOT_LIVE = /Exercise: not a live warning/u;
const SIX_PM = /6:00\s?pm AST$/u;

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

  it("says from when a warning counts while its start is still ahead", () => {
    const ahead = result("Actual");
    if (ahead.status !== "ok") throw new Error("setup");
    const groups = ahead.groups.map((group) => ({
      ...group,
      alerts: group.alerts.map((alert) => ({
        ...alert,
        starts: "2026-10-24T22:00:00Z",
      })),
    }));
    const { unmount } = render(<AlertGroups result={{ ...ahead, groups }} />);
    expect(screen.getByText("From").nextElementSibling).toHaveTextContent(
      SIX_PM
    );
    unmount();
    render(<AlertGroups result={result("Actual")} />);
    expect(screen.queryByText("From")).toBeNull();
  });

  it("shows an Exercise card labelled and without a link", () => {
    render(<AlertGroups result={result("Exercise")} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(NOT_LIVE)).toBeTruthy();
    expect(screen.getByText("Strong Wind")).toBeTruthy();
  });

  it("gives a drill no level colour or level heading, and leads with the label", () => {
    const { container } = render(<AlertGroups result={result("Exercise")} />);
    const level = severityLevel("Moderate");
    const classes = container.innerHTML;
    for (const token of [
      ...WARNING_LEVEL_SWATCH[level].split(" "),
      ...WARNING_LEVEL_SURFACE[level].split(" "),
    ]) {
      expect(classes).not.toContain(`"${token}"`);
      expect(classes).not.toContain(` ${token} `);
      expect(classes).not.toContain(`"${token} `);
      expect(classes).not.toContain(` ${token}"`);
    }
    expect(screen.queryByText(warningLevelHeading(level))).toBeNull();
    const first = container.querySelector(
      "li > div > span:nth-child(2) > span"
    );
    expect(first?.textContent).toBe("Exercise: not a live warning");
  });
});
