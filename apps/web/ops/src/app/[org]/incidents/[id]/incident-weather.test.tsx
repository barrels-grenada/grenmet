import type { IncidentDetail } from "@barrelsgd/api-client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IncidentWeather } from "./incident-weather";

afterEach(cleanup);

const incident = {
  airport: "TGPY",
  occurred_at: "2026-12-24T14:10:00Z",
  weather: null,
} as unknown as IncidentDetail;

function weather(observed_at: string | null, source = "observation") {
  const report = "METAR TGPY 241300Z 09012KT 9999 FEW020 29/23 Q1014";
  return {
    ...incident,
    weather: { observed_at, report, source, station: "TGPY" },
  } as IncidentDetail;
}

describe("IncidentWeather", () => {
  it("offers to find it for the airport of the incident", () => {
    render(<IncidentWeather action="/w" incident={incident} />);
    const [station] = screen.getAllByLabelText("Airport of the report");
    expect(station).toHaveValue("TGPY");
    expect(
      screen.getByRole("button", { name: "Find the weather report" })
    ).toBeEnabled();
  });

  it.each([
    ["2026-12-24T13:00:00Z", "1 h 10 min before the incident"],
    ["2026-12-24T14:30:00Z", "20 min after the incident"],
    ["2026-12-24T14:10:00Z", "at the time of the incident"],
  ])("says how far an observation of %s is", (observed, words) => {
    render(<IncidentWeather incident={weather(observed)} />);
    expect(screen.getByText(words, { exact: false })).toHaveTextContent(
      "From the Met Service observations."
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("marks a typed report, also without a time", () => {
    render(<IncidentWeather incident={weather(null, "manual")} />);
    expect(
      screen.getByText("The time of the observation is not known.", {
        exact: false,
      })
    ).toHaveTextContent("Typed in by a person.");
  });
});
