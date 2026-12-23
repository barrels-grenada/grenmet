import { cleanup, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { AlertGroups } from "@/components/pages/alert-groups";
import type { AlertsResult, CapStatus } from "@/lib/cap-alerts";
import ExercisePage from "./page";

const HEADLINE = "Strong wind expected";
const NOT_LIVE = /not a live warning/u;

function drill(status: CapStatus): AlertsResult {
  return {
    status: "ok",
    activeCount: 1,
    groups: [
      {
        name: "Wind",
        alerts: [
          {
            areas: [],
            event: "Strong Wind",
            expires: null,
            headline: HEADLINE,
            identifier: "GD-9",
            severity: "Moderate",
            status,
          },
        ],
      },
    ],
  };
}

it.each<CapStatus>(["Exercise", "Test"])(
  "quotes the label that the alerts page puts on a message with status %s",
  (status) => {
    render(<AlertGroups result={drill(status)} />);
    const label = screen.getByText(NOT_LIVE).textContent;
    // Nothing marks the headline itself, so the page must not promise that.
    expect(screen.getByText(HEADLINE)).toBeVisible();
    cleanup();

    const { container } = render(<ExercisePage />);
    expect(container).toHaveTextContent(`“${label}”`);
    expect(container).not.toHaveTextContent("EXERCISE");
    expect(container).toHaveTextContent("If in doubt, treat it as real.");
  }
);
