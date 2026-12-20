import type { GmsProLatestMetar } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CurrentConditions } from "@/components/current-conditions";
import { WarningsPanel } from "@/components/warnings-panel";

const NOW = Date.UTC(2026, 11, 19, 14);
const RAW = "METAR TGPY 191400Z 08014G25KT 9999 FEW020 28/22 Q1015=";
const AGE_20 = /Observed 20 min ago/u;
const STALE = /This report is 3 h 0 min ago/u;

function metar(
  observedAt: string,
  flight_category: "VFR" | "IFR" | null = "VFR"
): GmsProLatestMetar {
  return {
    metar: {
      ceiling_ft: null,
      flight_category,
      icao: "TGPY",
      observed_at: observedAt,
      raw_text: RAW,
      visibility_m: 9999,
      wind: { direction_deg: 80, gust_kt: 25, speed_kt: 14 },
    },
  };
}

describe("CurrentConditions", () => {
  it("shows the decoded METAR and the raw text under the GMS issuer", () => {
    render(
      <CurrentConditions
        metar={metar(new Date(NOW - 20 * 60_000).toISOString())}
        now={NOW}
      />
    );
    expect(screen.getByText("VFR")).toBeInTheDocument();
    expect(screen.getByText("Visual conditions")).toBeInTheDocument();
    expect(screen.getByText("E 14 kt")).toBeInTheDocument();
    expect(screen.getByText("Gusts 25 kt")).toBeInTheDocument();
    expect(screen.getByText("10 km or more")).toBeInTheDocument();
    expect(screen.getByText("No ceiling")).toBeInTheDocument();
    expect(screen.getByText(RAW)).toBeInTheDocument();
    expect(screen.getByText(AGE_20)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      document.querySelector('[data-slot="official-product"]')
    ).not.toBeNull();
  });

  it("warns plainly when the report is old", () => {
    render(
      <CurrentConditions
        metar={metar(new Date(NOW - 180 * 60_000).toISOString(), "IFR")}
        now={NOW}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(STALE);
    expect(screen.getByText("Instrument conditions")).toBeInTheDocument();
  });

  it("says so when no METAR is accepted or the call failed", () => {
    const { rerender } = render(
      <CurrentConditions metar={{ metar: null }} now={NOW} />
    );
    expect(screen.getByRole("status")).toHaveTextContent("No METAR");
    rerender(<CurrentConditions metar={null} now={NOW} />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });
});

describe("WarningsPanel", () => {
  it("lists warnings in effect with their issuer", () => {
    render(
      <WarningsPanel
        warnings={[
          {
            aviation: true,
            areas: ["Grenada"],
            categories: ["Met"],
            certainty: "Likely",
            description: "d",
            event: "Strong winds",
            expires: null,
            headline: "Strong winds expected",
            identifier: "w1",
            sent: new Date(NOW).toISOString(),
            severity: "Moderate",
            urgency: "Expected",
          },
        ]}
      />
    );
    expect(screen.getByText("Strong winds expected")).toBeInTheDocument();
    expect(screen.getByText("Moderate, aviation, Grenada")).toBeInTheDocument();
    expect(
      screen.getByText("Grenada Meteorological Service")
    ).toBeInTheDocument();
  });

  it("states none in effect and a failed call", () => {
    const { rerender } = render(<WarningsPanel warnings={[]} />);
    expect(screen.getByRole("status")).toHaveTextContent("No GMS warnings");
    rerender(<WarningsPanel warnings={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });
});
