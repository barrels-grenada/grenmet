import type { GmsProLatestMetar } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CurrentConditions } from "@/components/current-conditions";
import { WarningsPanel } from "@/components/warnings-panel";

const OBSERVED = /^Observed/u;
const NEW_YEARS_EVE = /issued Thu 31 Dec, 23:00/u;
const A_SPEED = / kt$/u;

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
    expect(screen.getByRole("alert").parentElement).toHaveTextContent(STALE);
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
    expect(screen.getByRole("status")).toHaveTextContent(
      "No public GMS warnings are in effect."
    );
    rerender(<WarningsPanel warnings={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });
});

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(NOW - minutes * MINUTE).toISOString();

describe("CurrentConditions at the edges", () => {
  it("is current at 90 minutes and flagged at 91", () => {
    const { rerender } = render(
      <CurrentConditions metar={metar(ago(90))} now={NOW} />
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Observed 1 h 30 min ago.")).toBeInTheDocument();
    rerender(<CurrentConditions metar={metar(ago(91))} now={NOW} />);
    expect(screen.getByRole("alert").parentElement).toHaveTextContent(
      "This report is 1 h 31 min ago. It may no longer reflect conditions at TGPY."
    );
    expect(screen.queryByText(OBSERVED)).toBeNull();
  });

  it("flags a report from the same clock time a day earlier", () => {
    render(<CurrentConditions metar={metar(ago(24 * 60))} now={NOW} />);
    expect(screen.getByRole("alert").parentElement).toHaveTextContent(
      "24 h 0 min ago"
    );
  });

  it("dates a new year's eve report by the Grenada calendar", () => {
    render(
      <CurrentConditions
        metar={metar("2027-01-01T03:00:00Z")}
        now={Date.parse("2027-01-01T06:00:00Z")}
      />
    );
    expect(screen.getByText(NEW_YEARS_EVE)).toBeInTheDocument();
    expect(screen.getByRole("alert").parentElement).toHaveTextContent(
      "3 h 0 min ago"
    );
  });

  it("shows no value, never a zero, for what the report does not give", () => {
    const report = metar(ago(10), null);
    render(
      <CurrentConditions
        metar={{
          metar: {
            ...(report.metar as NonNullable<GmsProLatestMetar["metar"]>),
            visibility_m: null,
            wind: null,
          },
        }}
        now={NOW}
      />
    );
    // Flight category, wind and visibility.
    expect(screen.getAllByText("No value")).toHaveLength(3);
    expect(screen.queryByText(A_SPEED)).toBeNull();
    expect(screen.queryByText("Calm")).toBeNull();
  });

  it("does not call a ceiling that was not observed no ceiling", () => {
    const report = metar(ago(10), null);
    render(
      <CurrentConditions
        metar={{
          metar: {
            ...(report.metar as NonNullable<GmsProLatestMetar["metar"]>),
            ceiling_unknown: true,
          },
        }}
        now={NOW}
      />
    );
    expect(screen.getByText("Not known")).toBeInTheDocument();
    expect(screen.queryByText("No ceiling")).toBeNull();
  });

  it("keeps IFR and its attention colour when the ceiling is not known", () => {
    const report = metar(ago(10), "IFR");
    render(
      <CurrentConditions
        metar={{
          metar: {
            ...(report.metar as NonNullable<GmsProLatestMetar["metar"]>),
            ceiling_unknown: true,
            visibility_m: 3000,
          },
        }}
        now={NOW}
      />
    );
    expect(screen.getByText("IFR")).toBeInTheDocument();
    expect(screen.getByText("Instrument conditions or worse")).toHaveClass(
      "text-destructive"
    );
    expect(screen.getByText("Cloud not fully reported")).toBeInTheDocument();
  });
});
