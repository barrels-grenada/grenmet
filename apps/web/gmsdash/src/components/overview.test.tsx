import type { GmsProTaf } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Overview, WindBars } from "@/components/overview";
import type { OverviewSummary } from "@/lib/overview";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 19, 14);
const TAF_TEXT = /TAF TGPY 190440Z/u;
const GMS_ISSUER = /Grenada Meteorological Service/u;
const NO_TAF = /No TAF has been issued yet/u;
const NOT_OFFICIAL = "Model guidance, not an official forecast";

const summary: OverviewSummary = {
  hours: [0, 1, 2].map((i) => ({
    gustKt: 20 + i,
    hour: String(10 + i),
    time: T0 + i * HOUR,
    windKt: 14,
  })),
  peak: { kt: 22, time: T0 + 2 * HOUR },
  rainMm: 1.5,
  start: {
    directionDeg: 80,
    gustKt: 20,
    temperatureC: 28.6,
    time: T0,
    windKt: 14,
  },
};
const run = {
  attribution: "Contains ECMWF data (CC-BY-4.0)",
  label: "ECMWF IFS",
  pointName: "Maurice Bishop International Airport (Grenada)",
  runTime: new Date(T0).toISOString(),
};
const taf: GmsProTaf = {
  aerodrome: "TGPY",
  issued_at: new Date(T0).toISOString(),
  message_type: "TAF",
  text: "TAF TGPY 190440Z 1906/2006 08014KT 9999 FEW020=",
  valid_from: new Date(T0).toISOString(),
  valid_to: new Date(T0 + 24 * HOUR).toISOString(),
} as GmsProTaf;

describe("Overview", () => {
  it("shows model tiles, the labelled meteogram and the raw TAF", () => {
    render(
      <Overview guidanceNote={null} run={run} summary={summary} tafs={[taf]} />
    );
    expect(screen.getByText("E 14 kt")).toBeInTheDocument();
    expect(screen.getByText("22 kt")).toBeInTheDocument();
    expect(screen.getByText("At 12:00 Grenada time")).toBeInTheDocument();
    expect(screen.getByText("1.5 mm")).toBeInTheDocument();
    expect(screen.getByText("29 °C")).toBeInTheDocument();
    expect(screen.getByText(NOT_OFFICIAL)).toBeInTheDocument();
    // Tiles sit inside the model guidance frame, with its attribution.
    const frame = document.querySelector('[data-slot="model-guidance"]');
    expect(frame).toContainElement(screen.getByText("Model gust, next 12 h"));
    expect(frame).toContainElement(screen.getByText("Model rain, next 12 h"));
    expect(frame).toContainElement(screen.getByText("1.5 mm"));
    expect(screen.getByText(run.attribution)).toBeInTheDocument();
    expect(screen.getByText(TAF_TEXT)).toBeInTheDocument();
    expect(screen.getByText(GMS_ISSUER)).toBeInTheDocument();
  });

  it("explains a missing model run and still shows the TAF", () => {
    render(
      <Overview
        guidanceNote="No model run has been stored for this point yet."
        run={null}
        summary={null}
        tafs={[taf]}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent("No model run");
    expect(screen.queryByText(NOT_OFFICIAL)).toBeNull();
    expect(screen.getByText(TAF_TEXT)).toBeInTheDocument();
  });

  it("says plainly when no TAF is issued or the call failed", () => {
    const { rerender } = render(
      <Overview guidanceNote={null} run={run} summary={summary} tafs={[]} />
    );
    expect(screen.getByText(NO_TAF)).toBeInTheDocument();
    rerender(
      <Overview guidanceNote={null} run={run} summary={summary} tafs={null} />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });
});

describe("WindBars", () => {
  it("draws one column per step and an accessible table", () => {
    render(<WindBars hours={summary.hours} />);
    expect(screen.getByTestId("wind-bars").children).toHaveLength(3);
    expect(screen.getAllByRole("row")).toHaveLength(4);
  });
});
