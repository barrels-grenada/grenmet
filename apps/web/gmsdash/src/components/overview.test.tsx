import type { GmsProTaf } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Overview, WindBars } from "@/components/overview";
import type { OverviewSummary } from "@/lib/overview";

const A_GUST = /^Gusts/u;
const A_PEAK_TIME = /^At /u;

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 19, 14);
const TAF_TEXT = /TAF TGPY 190440Z/u;
const GMS_ISSUER = /Grenada Meteorological Service/u;
const NO_RUN = /No model run/u;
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

const base = {
  guidanceNote: null,
  metar: { metar: null },
  now: T0,
  run,
  summary,
  tafs: [taf],
  warnings: [],
};

describe("Overview", () => {
  it("sizes both tile grids by their column and lets readings wrap", () => {
    render(
      <Overview
        {...base}
        metar={{
          metar: {
            ceiling_ft: 1200,
            flight_category: "IFR",
            icao: "TGPY",
            observed_at: new Date(T0).toISOString(),
            raw_text: "METAR TGPY 191400Z 08014KT 4000 BKN012=",
            visibility_m: 4000,
            wind: { direction_deg: 80, speed_kt: 14 },
          },
        }}
      />
    );
    for (const value of ["IFR", "4 km", "1,200 ft", "1.5 mm", "29 °C"]) {
      const card = screen.getByText(value).closest('[data-slot="card"]');
      expect(card).toHaveClass("overflow-visible", "wrap-anywhere");
      expect(card).not.toHaveClass("overflow-hidden");
      const grid = card?.parentElement;
      expect(grid).toHaveClass(
        "grid-cols-1",
        "@sm:grid-cols-2",
        "@4xl:grid-cols-4"
      );
      expect(grid).not.toHaveClass("md:grid-cols-4");
      expect(grid?.parentElement).toHaveClass("@container");
    }
  });

  it("shows model tiles, the labelled meteogram and the raw TAF", () => {
    render(<Overview {...base} tafs={[taf]} />);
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

  it("leads with current conditions and warnings above the model", () => {
    render(
      <Overview
        {...base}
        metar={{
          metar: {
            flight_category: "MVFR",
            icao: "TGPY",
            observed_at: new Date(T0).toISOString(),
            raw_text: "METAR TGPY 191400Z 08014KT 6000 BKN015=",
            visibility_m: 6000,
            wind: { direction_deg: 80, speed_kt: 14 },
          },
        }}
      />
    );
    const conditions = screen.getByText("Flight category");
    const model = screen.getByText("Model wind");
    expect(conditions.compareDocumentPosition(model)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(screen.getByText("MVFR")).toBeInTheDocument();
    expect(
      screen.getByText("No public GMS warnings are in effect.")
    ).toBeInTheDocument();
  });

  it("explains a missing model run and still shows the TAF", () => {
    render(
      <Overview
        {...base}
        guidanceNote="No model run has been stored for this point yet."
        run={null}
        summary={null}
        tafs={[taf]}
      />
    );
    expect(screen.getByText(NO_RUN)).toBeInTheDocument();
    expect(screen.queryByText(NOT_OFFICIAL)).toBeNull();
    expect(screen.getByText(TAF_TEXT)).toBeInTheDocument();
  });

  it("says plainly when no TAF is issued or the call failed", () => {
    const { rerender } = render(<Overview {...base} tafs={[]} />);
    expect(screen.getByText(NO_TAF)).toBeInTheDocument();
    rerender(<Overview {...base} tafs={null} />);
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

function tiles(over: Partial<OverviewSummary>) {
  render(<Overview {...base} summary={{ ...summary, ...over }} />);
}

describe("model tiles", () => {
  it("shows measured zeros as zeros", () => {
    tiles({
      peak: { kt: 0, time: T0 },
      rainMm: 0,
      start: {
        directionDeg: 0,
        gustKt: 0,
        temperatureC: 0,
        time: T0,
        windKt: 0,
      },
    });
    expect(screen.getByText("Calm")).toBeInTheDocument();
    expect(screen.getByText("Gusts 0 kt")).toBeInTheDocument();
    expect(screen.getByText("0 kt")).toBeInTheDocument();
    expect(screen.getByText("0 mm")).toBeInTheDocument();
    expect(screen.getByText("0 °C")).toBeInTheDocument();
    expect(screen.queryByText("No value")).toBeNull();
  });

  it("says no value, not zero, for what the model lacks", () => {
    tiles({
      peak: null,
      rainMm: null,
      start: {
        directionDeg: null,
        gustKt: null,
        temperatureC: null,
        time: T0,
        windKt: null,
      },
    });
    expect(screen.getAllByText("No value")).toHaveLength(4);
    expect(screen.queryByText(A_GUST)).toBeNull();
    expect(screen.queryByText(A_PEAK_TIME)).toBeNull();
  });

  it("gives a speed without a compass point when direction is missing", () => {
    tiles({
      start: {
        directionDeg: null,
        gustKt: null,
        temperatureC: 27.4,
        time: T0,
        windKt: 9,
      },
    });
    expect(screen.getByText("9 kt")).toBeInTheDocument();
    expect(screen.getByText("27 °C")).toBeInTheDocument();
  });
});

describe("WindBars table", () => {
  it("writes zero as 0 and a missing value as none", () => {
    render(
      <WindBars
        hours={[
          { gustKt: 0, hour: "23", time: T0, windKt: 0 },
          { gustKt: null, hour: "00", time: T0 + HOUR, windKt: null },
        ]}
      />
    );
    const [, calm, missing] = screen.getAllByRole("row");
    expect(calm).toHaveTextContent("2300");
    expect(missing).toHaveTextContent("00nonenone");
  });
});

describe("WindBars picture", () => {
  const calm = { gustKt: 0, hour: "23", time: T0, windKt: 0 };
  const missing = { gustKt: null, hour: "00", time: T0 + HOUR, windKt: null };
  const DASH_NOTE = "A dash marks an hour with no model wind.";

  it.each([
    ["wind without a gust", 14, null, false],
    ["a gust without wind", null, 20, true],
    ["neither wind nor gust", null, null, true],
    ["zero wind and zero gust", 0, 0, false],
  ])("marks a missing wind only: %s", (_case, windKt, gustKt, marked) => {
    render(<WindBars hours={[{ ...calm, gustKt, windKt }]} />);
    const [column] = screen.getByTestId("wind-bars").children;
    expect(column?.textContent).toBe(marked ? "–" : "");
    expect(screen.queryByText(DASH_NOTE, { exact: false }) !== null).toBe(
      marked
    );
  });

  it("keeps the dash out of the bars' layout so a gust keeps its height", () => {
    render(<WindBars hours={[{ ...missing, gustKt: 20 }]} />);
    expect(screen.getByText("–")).toHaveClass("absolute");
  });

  it("keeps a calm hour and a missing one apart side by side", () => {
    render(<WindBars hours={[calm, missing]} />);
    const [calmColumn, missingColumn] =
      screen.getByTestId("wind-bars").children;
    expect(calmColumn?.textContent).toBe("");
    expect(missingColumn).toHaveTextContent("–");
  });
});
