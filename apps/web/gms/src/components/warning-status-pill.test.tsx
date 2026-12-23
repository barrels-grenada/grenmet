import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { WarningStatusPill } from "@/components/warning-status-pill";
import type { AlertsResult, GreenStatus, LaterWarning } from "@/lib/cap-alerts";
import { WARNING_LEVEL_SURFACE } from "@/lib/warning-level";

const ONE_ACTIVE = /· 1 active$/u;

const ACTIVE: AlertsResult = {
  activeCount: 1,
  groups: [
    {
      alerts: [
        {
          areas: [],
          event: "Flood Watch",
          expires: null,
          headline: "Flooding possible",
          identifier: "a",
          severity: "Moderate",
          status: "Actual",
        },
      ],
      name: "Flood",
    },
  ],
  status: "ok",
};

it.each([
  [
    "no active alerts",
    { activeCount: 0, groups: [], status: "ok" },
    "No active alerts",
  ],
  ["an unreachable feed", { status: "unavailable" }, "Alerts unavailable"],
  ["active alerts", ACTIVE, ONE_ACTIVE],
] as const)(
  "shows only icon and colour for %s; screen readers still hear it",
  (_name, alerts, words) => {
    render(<WarningStatusPill alerts={alerts as AlertsResult} />);
    expect(screen.getByRole("link", { name: words })).toHaveAttribute(
      "href",
      "/alerts"
    );
    expect(screen.getByText(words)).toHaveClass("sr-only");
  }
);

const NO_WARNINGS: AlertsResult = { activeCount: 0, groups: [], status: "ok" };
const COUNT_1: GreenStatus = {
  status: "ok",
  count: 1,
  other: 0,
  complete: true,
};
const COUNT_3: GreenStatus = {
  status: "ok",
  count: 3,
  other: 0,
  complete: true,
};
const UNREADABLE: GreenStatus = { status: "unavailable" };
const INCOMPLETE: GreenStatus = {
  status: "ok",
  count: 0,
  other: 0,
  complete: false,
};
const OTHER: GreenStatus = { status: "ok", count: 0, other: 1, complete: true };

it.each([
  ["one Green alert in effect", COUNT_1, "Green alert in effect"],
  ["several Green alerts in effect", COUNT_3, "3 Green alerts in effect"],
  ["Green alerts that cannot be read", UNREADABLE, "Green alerts unavailable"],
  [
    "an incomplete outlook with nothing listed",
    INCOMPLETE,
    "Alert information may be incomplete",
  ],
  ["a GMS item that is not yet a warning", OTHER, "GMS alert in effect"],
] as const)(
  "says %s on the masthead, linking to /alerts, and never 'No active alerts'",
  (_name, green, words) => {
    render(<WarningStatusPill alerts={NO_WARNINGS} green={green} />);
    expect(screen.getByRole("link", { name: words })).toHaveAttribute(
      "href",
      "/alerts"
    );
    expect(screen.queryByText("No active alerts")).not.toBeInTheDocument();
  }
);

it("is grey, not green, when Green alerts cannot be read", () => {
  render(<WarningStatusPill alerts={NO_WARNINGS} green={UNREADABLE} />);
  const pill = screen.getByRole("link", { name: "Green alerts unavailable" });
  expect(pill).toHaveClass(WARNING_LEVEL_SURFACE.unknown.split(" ")[0] ?? "");
  expect(pill).not.toHaveClass(WARNING_LEVEL_SURFACE.none.split(" ")[0] ?? "");
});

it("shows the warning at once, whatever the outlook says", () => {
  render(<WarningStatusPill alerts={ACTIVE} green={UNREADABLE} />);
  expect(screen.getByRole("link", { name: ONE_ACTIVE })).toBeInTheDocument();
});

it("shows the words from a breakpoint up and keeps phones to icon and colour", () => {
  render(<WarningStatusPill alerts={NO_WARNINGS} wordsFrom="xl" />);
  const words = screen.getByText("No active alerts");
  expect(words).toHaveClass("sr-only", "xl:not-sr-only");
});

it.each([
  ["Alert information may be incomplete", INCOMPLETE, true],
  ["3 Green alerts in effect", COUNT_3, true],
  ["Green alert in effect", COUNT_1, false],
] as const)(
  "keeps '%s' off the menu of the main bar",
  (words, green, wraps) => {
    render(
      <WarningStatusPill alerts={NO_WARNINGS} green={green} wordsFrom="xl" />
    );
    const { classList } = screen.getByRole("link", { name: words });
    expect(classList.contains("xl:max-w-60")).toBe(wraps);
  }
);

it("shows the red level on two lines, at the size of the milder levels", () => {
  const [group] = ACTIVE.status === "ok" ? ACTIVE.groups : [];
  const [alert] = group?.alerts ?? [];
  if (!(group && alert)) throw new Error("no alert to work with");
  const red: AlertsResult = {
    activeCount: 1,
    groups: [{ ...group, alerts: [{ ...alert, severity: "Extreme" }] }],
    status: "ok",
  };
  render(<WarningStatusPill alerts={red} wordsFrom="xl" />);
  const { classList } = screen.getByRole("link", {
    name: "Take action now · 1 active",
  });
  expect(classList.contains("xl:max-w-60")).toBe(true);
  // No text size of its own: it keeps the size of the short words.
  expect([...classList].filter((name) => name.startsWith("xl:text-"))).toEqual([
    "xl:text-balance",
  ]);
});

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

// Phones show the sign alone, so an outlook that could not be read keeps its own.
it.each([
  [
    "information",
    "an outlook that was not asked for",
    undefined,
    "lucide-info",
  ],
  ["information", "a Green alert in effect", COUNT_1, "lucide-info"],
  ["question", "an unread outlook", UNREADABLE, "lucide-circle-question-mark"],
  ["question", "an incomplete one", INCOMPLETE, "lucide-circle-question-mark"],
] as const)(
  "shows the %s sign for a warning that starts later beside %s",
  (_sign, _outlook, green, sign) => {
    const { container } = render(
      <WarningStatusPill
        alerts={{ ...NO_WARNINGS, later: [LATER] }}
        green={green}
      />
    );
    expect(container.querySelector("svg")).toHaveClass(sign);
  }
);
