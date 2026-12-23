import { cleanup, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExerciseBanner } from "@/components/pages/exercise-banner";
import { AlertLists } from "@/components/pages/warnings-status";
import type { AlertsResult, CapStatus } from "@/lib/cap-alerts";
import type { GreenAlerts } from "@/lib/green-alerts";
import ExercisePage from "./page";

vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: async () => null }));

const HEADLINE = "Strong wind expected";

/** The API's answer: `activeCount` counts real warnings only. */
function answer(...statuses: CapStatus[]): AlertsResult {
  return {
    status: "ok",
    activeCount: statuses.filter((status) => status === "Actual").length,
    groups: [
      {
        name: "Wind",
        alerts: statuses.map((status) => ({
          areas: [],
          event: "Strong Wind",
          expires: null,
          headline: HEADLINE,
          identifier: `GD-${status}`,
          severity: "Moderate",
          status,
        })),
      },
    ],
  };
}

/** What the alerts page shows for an answer, with nothing in the outlook. */
async function alertsPage(alerts: AlertsResult): Promise<string> {
  const green = Promise.resolve<GreenAlerts>({
    complete: true,
    information: [],
    items: [],
    other: 0,
    status: "ok",
  });
  const lists = await AlertLists({ alerts, green });
  const { container } = render(
    <>
      <ExerciseBanner result={alerts} />
      {lists}
    </>
  );
  const text = container.textContent ?? "";
  cleanup();
  return text;
}

function exercisePage(): string {
  const { container } = render(<ExercisePage />);
  return container.textContent ?? "";
}

it.each<CapStatus>(["Exercise", "Test"])(
  "quotes the banner a visitor sees while only a message with status %s runs",
  async (status) => {
    const banner = "Exercise — this is a drill";
    expect(await alertsPage(answer(status))).toContain(banner);
    expect(exercisePage()).toContain(
      `While only practice messages are running, the alerts page shows the banner “${banner}”.`
    );
  }
);

it.each<CapStatus>(["Exercise", "Test"])(
  "quotes the label of a message with status %s beside a real warning",
  async (status) => {
    const label = `${status}: not a live warning`;
    expect(await alertsPage(answer("Actual", status))).toContain(label);
    expect(exercisePage()).toContain(`“${label}”`);
  }
);

it("promises no mark in the headline, and keeps the safe advice", () => {
  const text = exercisePage();
  expect(text).not.toContain("EXERCISE");
  expect(text).toContain("If in doubt, treat it as real.");
});
