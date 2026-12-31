import type {
  AerodromeReportPublic,
  AerodromeWeatherPublic,
} from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  AerodromeReports,
  AerodromeSummaryCard,
  SUMMARY_LABEL,
} from "@/components/pages/aerodrome-reports";

const NOW = new Date("2026-12-19T16:30:00Z");
const TAF_TEXT =
  "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 SCT250 BECMG 1922/2000 05006KT=";
const METAR_TEXT =
  "METAR TGPY 191600Z 06012KT 9999 FEW018 SCT100 28/23 Q1013 NOSIG=";

const taf: AerodromeReportPublic = {
  text: TAF_TEXT,
  reported_at: "2026-12-19T11:00:00Z",
  valid_until: "2026-12-20T12:00:00Z",
};
const metar: AerodromeReportPublic = {
  text: METAR_TEXT,
  reported_at: "2026-12-19T16:00:00Z",
  valid_until: "2026-12-19T17:30:00Z",
};
const summary = {
  headline: "Fine, with a steady breeze",
  now: "Wind from 060 degrees at 12 knots.",
  next_hours: ["From 22:00 UTC wind easing to 6 knots."],
  hazards: [],
  generated_at: "2026-12-19T16:05:00Z",
};
const weather = (
  changes: Partial<AerodromeWeatherPublic> = {}
): AerodromeWeatherPublic => ({
  aerodrome: "TGPY",
  metar,
  taf,
  summary_status: "ready",
  summary,
  ...changes,
});

describe("<AerodromeReports>", () => {
  it("shows the summary with the AI label beside the official reports", () => {
    render(<AerodromeReports now={NOW} weather={weather()} />);
    expect(screen.getByText(SUMMARY_LABEL)).toBeTruthy();
    expect(SUMMARY_LABEL).toBe(
      "Plain-language summary written by AI from the official report. For flight planning use the official TAF/METAR."
    );
    expect(screen.getByText("Fine, with a steady breeze")).toBeTruthy();
    expect(
      screen.getByText("From 22:00 UTC wind easing to 6 knots.")
    ).toBeTruthy();
    expect(screen.getByText(TAF_TEXT)).toBeTruthy();
    expect(screen.getByText(METAR_TEXT)).toBeTruthy();
  });

  it("calls the TAF issued, not verified", () => {
    const { container } = render(
      <AerodromeReports now={NOW} weather={weather()} />
    );
    expect(container).toHaveTextContent("Status: Issued by GMS");
    expect(container).not.toHaveTextContent("Verified");
  });

  it("hides the card but keeps the reports when the summary is null", () => {
    render(<AerodromeReports now={NOW} weather={weather({ summary: null })} />);
    expect(screen.queryByText(SUMMARY_LABEL)).toBeNull();
    expect(screen.getByText(TAF_TEXT)).toBeTruthy();
    expect(screen.getByText(METAR_TEXT)).toBeTruthy();
  });

  it("never shows a summary for an expired report, whatever the API sent", () => {
    const later = new Date("2026-12-19T18:00:00Z");
    render(<AerodromeReports now={later} weather={weather()} />);
    expect(screen.queryByText(SUMMARY_LABEL)).toBeNull();
    expect(screen.queryByText("Fine, with a steady breeze")).toBeNull();
    expect(screen.getByText(METAR_TEXT)).toBeTruthy();
  });

  it("lists hazards only when the reports name some", () => {
    const { rerender } = render(
      <AerodromeSummaryCard
        metar={metar}
        now={NOW}
        summary={summary}
        taf={taf}
      />
    );
    expect(screen.queryByText("Hazards in the reports")).toBeNull();
    rerender(
      <AerodromeSummaryCard
        metar={metar}
        now={NOW}
        summary={{ ...summary, hazards: ["Thunderstorms"] }}
        taf={taf}
      />
    );
    expect(screen.getByText("Hazards in the reports")).toBeTruthy();
    expect(screen.getByText("Thunderstorms")).toBeTruthy();
  });

  it("renders nothing for a missing report", () => {
    const { container } = render(
      <AerodromeSummaryCard
        metar={null}
        now={NOW}
        summary={summary}
        taf={taf}
      />
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("repeated items", () => {
  it("renders the same line twice without a duplicate-key warning", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <AerodromeSummaryCard
        metar={metar}
        now={NOW}
        summary={{
          ...summary,
          next_hours: ["Showers.", "Showers."],
          hazards: ["Thunderstorms", "Thunderstorms"],
        }}
        taf={taf}
      />
    );
    expect(screen.getAllByText("Showers.")).toHaveLength(2);
    expect(screen.getAllByText("Thunderstorms")).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
