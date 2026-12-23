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

const OTHER_WARNINGS = /^Other warnings in effect:/u;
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

  it("never gives an all-clear for one hazard alone while another warning is in effect", () => {
    render(
      <AlertGroups
        emptyLabel="No flood warning is in effect."
        only={["Flood / Heavy Rain"]}
        result={result("Actual")}
      />
    );
    expect(
      screen.getByText("No warnings are listed under this category.")
    ).toBeVisible();
    expect(screen.queryByText("No flood warning is in effect.")).toBeNull();
    expect(screen.getByText(OTHER_WARNINGS)).toHaveTextContent("Strong Wind");
    expect(
      screen.getByRole("link", { name: "See all warnings in effect" })
    ).toHaveAttribute("href", "/alerts");
  });

  it.each(["Actual", "Exercise"])(
    "names the warnings of other hazards below a list of its own (%s)",
    (status) => {
      const own = result(status);
      const other = result("Actual");
      if (own.status !== "ok" || other.status !== "ok")
        throw new Error("setup");
      const sea = own.groups.map((group) => ({
        ...group,
        alerts: group.alerts.map((alert) => ({
          ...alert,
          event: "Rough Seas",
        })),
        name: "Marine / Small Craft",
      }));
      render(
        <AlertGroups
          only={["Marine / Small Craft"]}
          result={{ ...own, groups: [...sea, ...other.groups] }}
        />
      );
      const line = screen.getByText(OTHER_WARNINGS);
      expect(line).toHaveTextContent("Strong Wind");
      expect(line).not.toHaveTextContent("Rough Seas");
    }
  );

  it("has no such line on the page with all warnings", () => {
    render(<AlertGroups result={result("Actual")} />);
    expect(screen.queryByText(OTHER_WARNINGS)).toBeNull();
  });

  it("does not name a drill of another hazard as a warning", () => {
    render(
      <AlertGroups
        emptyLabel="No flood warning is in effect."
        only={["Flood / Heavy Rain"]}
        result={result("Exercise")}
      />
    );
    expect(screen.queryByText(OTHER_WARNINGS)).toBeNull();
    expect(screen.getByText("No flood warning is in effect.")).toBeVisible();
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
