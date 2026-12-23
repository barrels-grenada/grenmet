import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ExerciseBanner } from "@/components/pages/exercise-banner";
import type { AlertsResult } from "@/lib/cap-alerts";

const DRILL = "Exercise — this is a drill";
const BOTH = "A real warning is in effect. An exercise is also running.";
const NO_ACTION = /Take no protective action/u;

function warning(name: string, status: string, severity = "Severe") {
  return {
    name,
    alerts: [
      {
        areas: [],
        event: name,
        expires: null,
        headline: name,
        identifier: `${name}-${status}`,
        severity,
        status,
      },
    ],
  };
}

/** Counts as the API does: real warnings only. */
function feed(...groups: ReturnType<typeof warning>[]): AlertsResult {
  const activeCount = groups
    .flatMap((group) => group.alerts)
    .filter((alert) => alert.status === "Actual").length;
  return { activeCount, groups, status: "ok" } as AlertsResult;
}

const DRILL_BESIDE_A_FLOOD = feed(
  warning("Tsunami", "Exercise"),
  warning("Flood / Heavy Rain", "Actual")
);

describe("ExerciseBanner", () => {
  it("says that a drill is a drill", () => {
    render(<ExerciseBanner result={feed(warning("Tsunami", "Exercise"))} />);
    expect(screen.getByRole("alert")).toHaveTextContent(DRILL);
    expect(screen.getByText(NO_ACTION)).toBeVisible();
  });

  it("does not hide a real warning that starts later behind a drill", () => {
    const [flood] = warning("Flood / Heavy Rain", "Actual").alerts;
    const result = {
      ...feed(warning("Tsunami", "Exercise")),
      later: [
        {
          ...flood,
          group: "Flood / Heavy Rain",
          starts: "2026-10-18T22:00:00Z",
        },
      ],
    } as AlertsResult;
    render(<ExerciseBanner result={result} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "A real warning starts later. An exercise is also running."
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps dark text on its yellow in the dark theme too", () => {
    render(<ExerciseBanner result={feed(warning("Tsunami", "Exercise"))} />);
    const banner = screen.getByRole("alert");
    expect(banner).toHaveClass(
      "bg-gm-warning-yellow-bg",
      "text-gm-warning-yellow-fg"
    );
    // The page's own text colour turns white in the dark theme.
    expect(banner.innerHTML).not.toContain("text-gm-text-");
  });

  it("stays off the page of a real warning when the drill is about another hazard", () => {
    const { container } = render(
      <ExerciseBanner
        only={["Flood / Heavy Rain"]}
        result={DRILL_BESIDE_A_FLOOD}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("stays on the page of the drill itself", () => {
    render(<ExerciseBanner only={["Tsunami"]} result={DRILL_BESIDE_A_FLOOD} />);
    expect(screen.getByRole("alert")).toHaveTextContent(DRILL);
  });

  it.each(["Severe", "Unknown"])(
    "never tells people to ignore a real warning on the same page (%s)",
    (severity) => {
      render(
        <ExerciseBanner
          result={feed(
            warning("Tsunami", "Exercise"),
            warning("Flood / Heavy Rain", "Actual", severity)
          )}
        />
      );
      expect(screen.getByRole("status")).toHaveTextContent(BOTH);
      expect(screen.getByRole("status")).toHaveTextContent("marked Exercise");
      expect(screen.queryByText(DRILL)).toBeNull();
      expect(screen.queryByText(NO_ACTION)).toBeNull();
    }
  );

  it("shows nothing for real warnings alone or an unread feed", () => {
    const { container, rerender } = render(
      <ExerciseBanner result={feed(warning("Wind", "Actual"))} />
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<ExerciseBanner result={{ status: "unavailable" }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
