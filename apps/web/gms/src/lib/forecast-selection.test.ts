import type { PublicForecast } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  conditionFor,
  unavailableWeather,
  weatherFromForecast,
} from "./forecast-selection";

// en-GB abbreviates September as "Sept" on current ICU; match either.
const EVENING_TITLE = /^From the 13 Sept? evening forecast$/u;

function selection(): PublicForecast {
  return {
    as_of: "2026-09-14T22:00:00Z",
    timezone: "America/Grenada",
    base_date: "2026-09-14",
    observation: null,
    periods: Array.from({ length: 5 }, (_, index) => ({
      date: `2026-09-${14 + index}`,
      valid_from: "2026-09-14T22:00:00Z",
      valid_to: "2026-09-15T11:00:00Z",
      source: {
        product_id: "7d517fe0-a25b-4f12-a2b4-eaaed8116010",
        revision: 2,
        kind: "evening",
        issued_at: "2026-09-14T22:00:00Z",
        published_at: "2026-09-14T22:00:00Z",
      },
      period_key: index ? `day${index}` : "",
      high: index ? 32 : null,
      low: 25,
      details: {
        summary: "LOCAL TEST — Fair",
        wind: "ENE",
        seaState: "Moderate",
        highTides: "09:15",
        word: "Cloudy",
        definition: "Cloud cover",
      },
    })),
  };
}
describe("forecast presentation", () => {
  it("renders backend-selected dates and values without reselecting against the browser clock", () => {
    const result = weatherFromForecast(selection());
    expect(result.baseDate).toBe("2026-09-14");
    expect(result.days[0]?.title).toBe("Tonight");
    expect(result.days[0]?.high).toBeNull();
    expect(result.days[0]?.summary).toBe("LOCAL TEST — Fair");
    expect(result.days[0]?.condition).toBe("sunny");
    expect(result.days[0]?.conditions).toContainEqual({
      label: "High Tide",
      value: "09:15",
    });
    expect(result.days[0]?.conditions).not.toContainEqual({
      label: "Word of the day",
      value: "Cloudy",
    });
    expect(result.days[4]?.date).toBe("2026-09-18");
    expect(result.days[4]?.high).toBe(32);
  });
  it("labels today's issues oldest first for the forecast tabs", () => {
    const data = selection();
    const [first] = data.periods;
    if (!first) {
      throw new Error("expected a forecast period");
    }
    const morning = {
      ...first,
      source: first.source && {
        ...first.source,
        kind: "morning" as const,
        issued_at: "2026-09-14T11:00:00Z",
      },
    };
    data.today_issues = [morning, first];
    const result = weatherFromForecast(data);
    expect(result.todayIssues.map((issue) => issue.label)).toEqual([
      "Morning",
      "Evening",
    ]);
    expect(result.todayIssues[1]?.day.summary).toBe("LOCAL TEST — Fair");
    expect(weatherFromForecast(selection()).todayIssues).toEqual([]);
  });
  it("keeps the latest issue time even when today has no issue yet", () => {
    const data = selection();
    const [today] = data.periods;
    if (!today) {
      throw new Error("expected a forecast period");
    }
    today.source = null;
    expect(weatherFromForecast(data).lastIssuedAt).toBe("2026-09-14T22:00:00Z");
    for (const period of data.periods) {
      period.source = null;
    }
    expect(weatherFromForecast(data).lastIssuedAt).toBeNull();
  });
  it("distinguishes missing publication from a service outage", () => {
    const data = selection();
    const [period] = data.periods;
    if (!period) {
      throw new Error("expected a forecast period");
    }
    period.source = null;
    const result = weatherFromForecast(data);
    expect(result.days[0]?.title).toBe("Awaiting today’s morning forecast");
    const outage = unavailableWeather();
    expect(outage.days).toHaveLength(5);
    expect(
      outage.days.every((day) => day.high === null && day.low === null)
    ).toBe(true);
    expect(outage.label).toContain("cannot be retrieved");
  });
  it("names the evening forecast when today comes from its outlook", () => {
    const data = selection();
    const [today] = data.periods;
    if (!today) {
      throw new Error("expected a forecast period");
    }
    // No issue yet today: the API sends the 13th's evening outlook, day 1.
    today.period_key = "day1";
    today.high = 31;
    if (!today.source) {
      throw new Error("expected a forecast source");
    }
    today.source.kind = "evening";
    today.source.issued_at = "2026-09-13T22:00:00Z";
    const result = weatherFromForecast(data);
    expect(result.days[0]?.title).toMatch(EVENING_TITLE);
    expect(result.days[0]?.high).toBe(31);
    expect(result.days[1]?.title).toBe("Forecast for 2026-09-15");
  });
  it("formats the report time without labelling it a measured observation time", () => {
    const data = selection();
    const source = data.periods[0]?.source;
    if (!source) throw new Error("Fixture source missing");
    data.observation = {
      temperature: 25.9,
      source,
      time_basis: "product_issue",
    };
    const result = weatherFromForecast(data);
    expect(result.observation?.temperature).toBe(25.9);
    expect(result.observation?.observedAt).toContain("Reported");
  });
});

describe("structured conditions from the forecast feed", () => {
  it("uses the feed's formatted tiles and icon names", () => {
    const forecast = selection();
    const [period] = forecast.periods;
    if (!period) {
      throw new Error("expected a forecast period");
    }
    period.conditions = [
      { icon: "wind", value: "12–23 mph", label: "Wind speed (10–20 kt)" },
      { icon: "arrow-up-to-line", value: "05:50", label: "High tide (0.6 m)" },
    ];
    const [today] = weatherFromForecast(forecast).days;
    expect(today?.conditions).toEqual([
      { icon: "wind", value: "12–23 mph", label: "Wind speed (10–20 kt)" },
      { icon: "arrow-up-to-line", value: "05:50", label: "High tide (0.6 m)" },
    ]);
  });
});

describe("conditionFor", () => {
  it("uses the forecaster's Conditions choice for the icon", () => {
    expect(conditionFor("A pleasant day.", "Clear")).toBe("sunny");
    expect(conditionFor("A pleasant day.", "Fair")).toBe("sunny");
    expect(conditionFor("A pleasant day.", "Partly cloudy")).toBe(
      "partly-cloudy"
    );
    expect(conditionFor("A pleasant day.", "Overcast")).toBe("cloudy");
  });

  it("lets rain in the weather types win over cloud cover", () => {
    expect(conditionFor("Partly cloudy.", "Partly cloudy", "Showers")).toBe(
      "showers"
    );
  });

  it("keeps the forecaster's choice over the words", () => {
    expect(conditionFor("Fair and dry, no rain expected.", "Clear")).toBe(
      "sunny"
    );
    expect(conditionFor("Isolated thunder later.", "Fair")).toBe("sunny");
  });

  it("never reads no rain as rain in older issues", () => {
    expect(conditionFor("Fair and dry, no rain expected.")).toBe("sunny");
    expect(conditionFor("Scattered showers this afternoon.")).toBe("showers");
  });

  it("falls back to the words for issues saved without a choice", () => {
    expect(conditionFor("Partly cloudy and breezy.")).toBe("partly-cloudy");
    // A few light showers on a fair day keep the sun; steady rain does not.
    expect(conditionFor("Mostly fair with a brief light shower or two.")).toBe(
      "passing-showers"
    );
    expect(conditionFor("Cloudy with periods of rain.")).toBe("showers");
    expect(conditionFor("Fair and sunny.")).toBe("sunny");
    expect(conditionFor("Mostly cloudy.", "Unknown")).toBe("cloudy");
  });

  it.each([
    "Clear, dry and bright. No showers expected.",
    "Clear at first with no rain. Thunderstorms after midnight.",
    "Dust haze will clear by midday.",
    "Not clear.",
    "No longer clear.",
    "High surf. Keep clear of the beach.",
  ])("takes no sky from the word clear in the text: %s", (text) => {
    expect(conditionFor(text)).toBeNull();
    expect(conditionFor(text, undefined, "", true)).toBeNull();
  });

  it("still knows the other words beside clear", () => {
    expect(conditionFor("Cloudy at first, clear later.")).toBe("cloudy");
    expect(conditionFor("Clear at first. Showers after midnight.")).toBe(
      "showers"
    );
  });

  it("calls a chosen Clear or Fair by its name at night, never sunny", () => {
    const at = (sky: string, night: boolean, types = "") =>
      conditionFor("A pleasant night.", sky, types, night);
    expect(at("Clear", true)).toBe("clear");
    expect(at("Fair", true)).toBe("fair");
    expect(at("Overcast", true)).toBe("cloudy");
    expect(at("Clear", true, "Showers")).toBe("showers");
    expect(at("Clear", false)).toBe("sunny");
  });

  it("uses the night only for the evening issue's own period", () => {
    const data = selection();
    for (const period of data.periods) {
      period.details = { ...period.details, condition: "Clear" };
    }
    const skies = () =>
      weatherFromForecast(data).days.map((day) => day.condition);
    // The outlook days of an evening issue are days.
    expect(skies()).toEqual(["clear", "sunny", "sunny", "sunny", "sunny"]);
    const [today] = data.periods;
    if (!today?.source) throw new Error("expected a forecast source");
    today.source.kind = "morning";
    expect(skies()[0]).toBe("sunny");
  });

  it("names no sky when neither a choice nor a known word does", () => {
    expect(conditionFor("A pleasant evening.")).toBeNull();
    expect(conditionFor("Not supplied", "")).toBeNull();
  });
});
