import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AlertGroups } from "@/components/pages/alert-groups";
import type { AlertsResult, LaterWarning } from "@/lib/cap-alerts";
import { severityLevel } from "@/lib/cap-alerts";
import {
  WARNING_LEVEL_SURFACE,
  WARNING_LEVEL_SWATCH,
  warningLevelHeading,
} from "@/lib/warning-level";

const OTHER_WARNINGS = /^Other warnings in effect:/u;
const NOT_LIVE = /Exercise: not a live warning/u;
const OTHER_LATER = /^Other warnings that start later: Gale Warning\./u;
const LATER: LaterWarning = {
  areas: ["South"],
  event: "Gale Warning",
  expires: "2026-10-19T04:00:00Z",
  group: "Wind",
  headline: "Gales tonight",
  identifier: "GD-LATER",
  severity: "Extreme",
  starts: "2026-10-18T22:00:00Z",
  status: "Actual",
};
const COMING: AlertsResult = {
  activeCount: 0,
  groups: [],
  later: [LATER],
  status: "ok",
};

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

describe("a warning that starts later", () => {
  it.each([{ only: undefined }, { only: ["Wind"] }])(
    "is named with its start, never as nothing (only: $only)",
    ({ only }) => {
      render(
        <AlertGroups emptyLabel="No warnings." only={only} result={COMING} />
      );
      const list = screen.getByRole("region", {
        name: "Alerts that start later",
      });
      expect(list).toHaveTextContent("StartsSun 18 Oct, 6:00 pm AST");
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/alerts/GD-LATER"
      );
      expect(screen.queryByText("No warnings.")).toBeNull();
    }
  );

  it("is named on the page of another hazard", () => {
    render(
      <AlertGroups
        emptyLabel="No flood warning is in effect."
        only={["Flood / Heavy Rain"]}
        result={COMING}
      />
    );
    expect(screen.getByText(OTHER_LATER)).toBeVisible();
    expect(screen.queryByText("No flood warning is in effect.")).toBeNull();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/alerts");
  });

  it("stands below what is in effect", () => {
    render(<AlertGroups result={{ ...result("Actual"), later: [LATER] }} />);
    expect(
      screen
        .getAllByRole("region")
        .map((part) => part.getAttribute("aria-label"))
    ).toEqual(["Wind", "Alerts that start later"]);
  });
});
