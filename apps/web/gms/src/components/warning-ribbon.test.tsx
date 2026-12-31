import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { WarningRibbon } from "@/components/warning-ribbon";
import type { AlertsResult, LaterWarning } from "@/lib/cap-alerts";
import { WARNING_LEVEL_SURFACE } from "@/lib/warning-level";

const NONE: AlertsResult = { activeCount: 0, groups: [], status: "ok" };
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

it("is silent only while no warning is in effect or to come", () => {
  const { container, rerender } = render(<WarningRibbon alerts={NONE} />);
  expect(container).toBeEmptyDOMElement();

  rerender(<WarningRibbon alerts={{ ...NONE, later: [LATER] }} />);
  const band = screen.getByRole("link");
  expect(band).toHaveAttribute("href", "/alerts");
  expect(band).toHaveTextContent("1 alert starts later");
  // The ribbon does not read the Green alerts, so it does not say that none is in effect.
  expect(band).toHaveTextContent("See where and when it starts.");
  expect(band).not.toHaveTextContent("in effect");
  expect(band).toHaveClass(...WARNING_LEVEL_SURFACE.unknown.split(" "));
});
