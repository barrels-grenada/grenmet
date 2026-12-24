import type { PublicObservation } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DayCard, NowCard } from "@/components/home/hero-card";
import { currentConditions } from "@/lib/current-conditions";
import type { ForecastDayData } from "@/lib/forecast-data";

// 18:00Z is 14:00 AST on 10 Nov 2026 (Grenada is UTC-4 all year).
const NOW = new Date("2026-11-10T18:00:00Z");

function observation(observedAt: string): PublicObservation {
  return {
    station_id: "78958",
    observed_at: observedAt,
    status: "accepted",
    temperature_c: 29,
    wind_calm: false,
    wind_direction: "ESE",
    wind_speed_kt: 12,
    weather: "Partly cloudy",
  } as PublicObservation;
}

const issuedDay = (
  overrides: Partial<ForecastDayData> = {}
): ForecastDayData => ({
  date: "2026-11-10",
  condition: "partly-cloudy",
  conditions: [{ label: "Max Temp", value: "31°C" }],
  high: 31,
  low: 24,
  source: "",
  summary: "Partly cloudy, with a few showers.",
  title: "Forecast",
  ...overrides,
});

const LAST_OBSERVED = /Last observed/u;
const OUT_OF_DATE = /Out of date/u;
const PROVISIONAL = /provisional/u;
const TODAY = /today/iu;
const HIGHEST_SO_FAR = /highest so far/u;
const HIGHEST_TODAY = /Highest today/u;

describe("<NowCard> on the homepage weather box", () => {
  it("labels a reading within two hours as Now", () => {
    render(
      <NowCard
        current={currentConditions(observation("2026-11-10T13:00"))}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );
    expect(screen.getByText("Now · MBIA")).toBeInTheDocument();
    expect(screen.queryByText(LAST_OBSERVED)).toBeNull();
  });

  it("says a reading older than two hours was last observed, with its time", () => {
    render(
      <NowCard
        current={currentConditions(observation("2026-11-10T11:00"))}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );
    expect(
      screen.getByText("Last observed 11:00 a.m. · MBIA")
    ).toBeInTheDocument();
    expect(screen.queryByText("Now · MBIA")).toBeNull();
  });

  it("keeps a reading exactly two hours old as Now", () => {
    render(
      <NowCard
        current={currentConditions(observation("2026-11-10T12:00"))}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );
    expect(screen.getByText("Now · MBIA")).toBeInTheDocument();
  });

  it("shows an Out of date badge with the age of a reading over two hours old", () => {
    render(
      <NowCard
        current={currentConditions(observation("2026-11-10T11:00"))}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );
    expect(
      screen.getByText("Out of date · 3 hours old", { exact: false })
    ).toBeInTheDocument();
  });

  it("shows no Out of date badge for a fresh reading", () => {
    render(
      <NowCard
        current={currentConditions(observation("2026-11-10T13:00"))}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );
    expect(screen.queryByText(OUT_OF_DATE)).toBeNull();
  });
});

describe("<NowCard> when a side figure is not approved yet", () => {
  const card = (marks: Partial<PublicObservation>) =>
    render(
      <NowCard
        current={currentConditions({
          ...observation("2026-11-10T13:00"),
          max_temperature_c: 31.3,
          min_temperature_c: 25.4,
          ...marks,
        })}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );

  it("names the one that is provisional", () => {
    card({ max_temperature_provisional: true });
    expect(
      screen.getByText("The highest so far is provisional")
    ).toBeInTheDocument();
  });

  it("names both when both are", () => {
    card({
      max_temperature_provisional: true,
      min_temperature_provisional: true,
    });
    expect(
      screen.getByText("The lowest and highest so far are provisional")
    ).toBeInTheDocument();
  });

  it("says when the first reading is while the highest is still to come", () => {
    card({
      max_temperature_c: null,
      max_temperature_due_at: "2026-11-10T18:00:00Z",
    });
    expect(
      screen.getByText("Highest today: first reading at 14:00")
    ).toBeInTheDocument();
    expect(screen.queryByText("highest so far today")).toBeNull();
    expect(screen.getByText("lowest so far today")).toBeInTheDocument();
  });

  it("does not call the extremes of another day today's", () => {
    render(
      <NowCard
        current={currentConditions({
          ...observation("2026-11-09T08:00"),
          max_temperature_due_at: "2026-11-09T18:00:00Z",
          min_temperature_c: 25.4,
        })}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );
    expect(screen.getByText("lowest so far on 9 Nov")).toBeInTheDocument();
    expect(screen.queryByText(TODAY)).toBeNull();
  });

  it("announces no first reading beside the figures of another day", () => {
    // 23:58 on the 10th, with the reading of 00:00 on the 11th already stored.
    render(
      <NowCard
        current={currentConditions({
          ...observation("2026-11-11T00:00"),
          max_temperature_due_at: "2026-11-11T18:00:00Z",
          min_temperature_c: 25.4,
        })}
        fallbackTemperature={null}
        now={new Date("2026-11-11T03:58:00Z")}
        station="MBIA"
      />
    );
    expect(screen.getByText("Lowest is for 11 Nov")).toBeInTheDocument();
    expect(screen.queryByText(HIGHEST_TODAY)).toBeNull();
  });

  it("puts what is to come before what is provisional", () => {
    card({
      max_temperature_c: null,
      max_temperature_due_at: "2026-11-10T18:00:00Z",
      min_temperature_provisional: true,
    });
    expect(
      screen.getByText(
        "Highest today: first reading at 14:00 · The lowest so far is provisional"
      )
    ).toBeInTheDocument();
  });

  it("says nothing when both are approved", () => {
    card({});
    expect(screen.queryByText(PROVISIONAL)).toBeNull();
  });
});

describe("<NowCard> lowest and highest so far", () => {
  const card = (observedAt: string, extremes: Partial<PublicObservation>) =>
    render(
      <NowCard
        current={currentConditions({ ...observation(observedAt), ...extremes })}
        fallbackTemperature={null}
        now={NOW}
        station="MBIA"
      />
    );

  it("calls them today's for a reading of today", () => {
    card("2026-11-10T14:00", {
      max_temperature_c: 31.3,
      min_temperature_c: 25.4,
    });
    expect(screen.getByText("lowest so far today")).toBeInTheDocument();
    expect(screen.getByText("highest so far today")).toBeInTheDocument();
  });

  it("names the day of an older reading instead of today", () => {
    card("2026-11-09T15:00", {
      max_temperature_c: 31.3,
      min_temperature_c: 25.4,
    });
    expect(screen.getByText("lowest so far on 9 Nov")).toBeInTheDocument();
    expect(screen.getByText("highest so far on 9 Nov")).toBeInTheDocument();
    expect(screen.queryByText(TODAY)).toBeNull();
  });

  it("shows the day beside Now just after midnight", () => {
    render(
      <NowCard
        current={currentConditions({
          ...observation("2026-11-09T23:00"),
          max_temperature_c: 31.3,
          min_temperature_c: 25.4,
        })}
        fallbackTemperature={null}
        now={new Date("2026-11-10T04:20:00Z")}
        station="MBIA"
      />
    );
    expect(screen.getByText("Now · MBIA")).toBeInTheDocument();
    expect(
      screen.getByText("Lowest and highest are for 9 Nov")
    ).toBeInTheDocument();
  });

  it("leaves the highest out until it has been read", () => {
    card("2026-11-10T13:00", {
      max_temperature_c: null,
      min_temperature_c: 25.4,
    });
    expect(screen.getByText("lowest so far today")).toBeInTheDocument();
    expect(screen.queryByText(HIGHEST_SO_FAR)).toBeNull();
    expect(screen.queryByText("▲")).toBeNull();
  });
});

describe("<DayCard> forecast card", () => {
  it("shows the forecast with no label while it is in effect", () => {
    render(
      <DayCard
        condition="partly-cloudy"
        day={issuedDay({ validTo: "2026-11-10T18:00" })}
        now={NOW}
      />
    );
    expect(
      screen.getByText("Partly cloudy, with a few showers.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the forecast words and says it expired at its valid-to time", () => {
    render(
      <DayCard
        condition="partly-cloudy"
        day={issuedDay({ validTo: "2026-11-10T05:00" })}
        now={new Date("2026-11-10T09:00:00Z")}
      />
    );
    expect(
      screen.getByText("Partly cloudy, with a few showers.")
    ).toBeInTheDocument();
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Warning:");
    expect(notice.textContent).toContain(
      "This forecast expired at 5:00 a.m. AST; the next issue is due 7:00 a.m."
    );
  });

  it("says validity is not supplied when the forecast has no valid-to", () => {
    render(<DayCard condition="cloudy" day={issuedDay()} now={NOW} />);
    expect(screen.getByRole("status").textContent).toContain(
      "Validity time not supplied"
    );
  });
});

describe("<DayCard> temperature units", () => {
  it("shows the high with its unit and the low in both systems", () => {
    const { container } = render(
      <DayCard condition="partly-cloudy" day={issuedDay()} now={NOW} />
    );
    const text = container.textContent ?? "";
    expect(text).toContain("31°C");
    expect(text).toContain("88°F");
    // The low goes without the letter: the big number beside it has it.
    expect(text).toContain("24°");
    expect(text).toContain("75°");
  });
});
