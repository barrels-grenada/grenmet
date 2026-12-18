import type { EventIconCatalogue } from "@barrelsgd/gms/components/event-icon";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AlertGroups } from "@/components/pages/alert-groups";
import { WarningLegend } from "@/components/pages/warning-legend";
import { WarningStatusBand } from "@/components/pages/warning-status-band";
import type { AlertsResult, PublicAlert } from "@/lib/cap-alerts";

const NOT_ALL_CLEAR = /not an all-clear/iu;
const NOT_RETRIEVED = /cannot be retrieved right now/iu;
const FEED_DOWN = /CAP feed not responding/u;
const NONE_IN_EFFECT = /^There are no alerts in effect/u;

const CHECKED_AT = new Date("2026-09-28T20:40:00Z");

function result(alerts: PublicAlert[]): AlertsResult {
  return {
    activeCount: alerts.length,
    groups: [{ alerts, name: "Wind" }],
    status: "ok",
  };
}

const GALE: PublicAlert = {
  areas: ["Grenada", "Carriacou"],
  event: "Gale Warning",
  expires: null,
  headline: "Gale force winds this evening",
  identifier: "gale-1",
  severity: "Severe",
  status: "Actual",
};

const ICONS: EventIconCatalogue = {
  credit: "Source: OCHA",
  credit_url: "https://brand.unocha.org/d/xEPytAUjC3sH/icons",
  enabled: true,
  items: [
    {
      event: "gale warning",
      icon: {
        shapes: [{ attributes: { d: "M0 0h4v4z" }, tag: "path" }],
        view_box: "0 0 48 48",
      },
    },
  ],
};

describe("AlertGroups", () => {
  it("draws the event icon beside the event, hidden from assistive technology, with the OCHA credit", () => {
    const { container } = render(
      <AlertGroups icons={ICONS} result={result([GALE])} />
    );
    const icon = container.querySelector("svg[viewBox='0 0 48 48']");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("link", { name: "Source: OCHA" })).toBeVisible();
    expect(screen.getByText("Gale Warning")).toBeVisible();
  });

  it("shows no icon and no credit when the icons are off", () => {
    const { container } = render(<AlertGroups result={result([GALE])} />);
    expect(container.querySelector("svg[viewBox='0 0 48 48']")).toBeNull();
    expect(screen.queryByRole("link", { name: "Source: OCHA" })).toBeNull();
  });

  it("omits the credit when no listed warning has an icon", () => {
    render(
      <AlertGroups
        icons={{ ...ICONS, items: [{ event: "gale warning", icon: null }] }}
        result={result([GALE])}
      />
    );
    expect(screen.queryByRole("link", { name: "Source: OCHA" })).toBeNull();
  });

  it("states each warning's level in words, matching the header pill", () => {
    render(<AlertGroups result={result([GALE])} />);
    // Severe is Orange "Be prepared" everywhere (severityLevel), never red.
    expect(screen.getByText("Orange · Be prepared")).toBeInTheDocument();
    expect(screen.getByText("Grenada, Carriacou")).toBeInTheDocument();
    expect(screen.getByText("Until further notice")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/alerts/gale-1");
  });

  it("shows an unstated severity as grey words, never a colour", () => {
    const { container } = render(
      <AlertGroups result={result([{ ...GALE, severity: "Unknown" }])} />
    );
    expect(screen.getByText("Severity not stated")).toBeInTheDocument();
    expect(container.querySelector(".bg-gm-warning-red-bg")).toBeNull();
    expect(container.querySelector(".bg-gm-warning-grey-bg")).not.toBeNull();
  });

  it("says plainly when nothing is in effect", () => {
    render(<AlertGroups result={result([])} />);
    expect(screen.getByText(NONE_IN_EFFECT)).toBeInTheDocument();
  });

  it("never shows an outage as an empty list", () => {
    render(<AlertGroups result={{ status: "unavailable" }} />);
    expect(screen.getByText(NOT_RETRIEVED)).toBeInTheDocument();
    expect(screen.queryByText(NONE_IN_EFFECT)).not.toBeInTheDocument();
  });
});

describe("WarningStatusBand", () => {
  it("repeats the pill wording and the level guidance", () => {
    render(
      <WarningStatusBand alerts={result([GALE])} checkedAt={CHECKED_AT} />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Be prepared · 1 active"
    );
    expect(
      screen.getByText("Last checked 16:40 AST · CAP feed OK", {
        exact: false,
      })
    ).toBeInTheDocument();
  });

  it("marks a feed outage as not an all-clear", () => {
    render(
      <WarningStatusBand
        alerts={{ status: "unavailable" }}
        checkedAt={CHECKED_AT}
      />
    );
    expect(screen.getByText("Alerts unavailable")).toBeInTheDocument();
    expect(screen.getByText(NOT_ALL_CLEAR)).toBeInTheDocument();
    expect(screen.getByText(FEED_DOWN)).toBeInTheDocument();
  });
});

describe("WarningLegend", () => {
  it("names every level, with the colour beside each swatch", () => {
    render(<WarningLegend />);
    for (const label of [
      "No active alerts",
      "Green alert",
      "Yellow · Be aware",
      "Orange · Be prepared",
      "Red · Take action now",
      "Status unavailable",
    ]) {
      // "No active alerts" is both the label and its guidance line.
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
  });
});
