import type { ForecastPeriod, PublicForecast } from "@barrelsgd/api-client";
import type {
  Condition,
  ForecastDayData,
  TodayIssue,
  WeatherSnapshot,
} from "@/lib/forecast-data";
import type { Measure } from "@/lib/units";
import { DEFAULT_UNITS, formatMeasure } from "@/lib/units";
import type { ForecastCondition, WeatherCondition } from "@/lib/weather-icons";

const ISSUE_LABELS: Record<string, string> = {
  morning: "Morning",
  midday: "Midday",
  evening: "Evening",
};
const PERIOD_TITLES: Record<string, string> = {
  morning: "Morning Forecast",
  midday: "Midday Forecast",
  evening: "Tonight",
};
/** The forecast desk's Conditions choices (cloud amount) as icons. */
const SKY_CHOICES: Record<string, WeatherCondition> = {
  clear: "sunny",
  fair: "sunny",
  "partly cloudy": "partly-cloudy",
  cloudy: "cloudy",
  overcast: "cloudy",
};
/** The same choices for the evening issue's own night. */
const NIGHT_CHOICES: Record<string, ForecastCondition> = {
  ...SKY_CHOICES,
  clear: "clear",
  fair: "fair",
};
const RAIN_WORDS = ["shower", "rain", "thunder", "drizzle"];
const NO_RAIN = /\b(?:no|without|little chance of) (?:rain|showers?)\b/u;

/** Words for showers that come and go; any heavier or steadier word outranks them. */
const FEW = /\b(?:brief|few|isolated|or two)\b/u;
const HEAVIER =
  /moderate|heavy|thunder|\brain\b|drizzle|numerous|occasional|periods/u;

/**
 * Showers as a picture: the sun stays in it when they are light and pass on a
 * fair day, so "mostly fair with a few showers" never looks like a wet day
 * (owner, 23 Dec 2026). A night has no sun to show.
 */
function showersFor(
  words: string,
  sky: string | undefined,
  night: boolean
): WeatherCondition {
  if (night || HEAVIER.test(words)) return "showers";
  const isFair = sky === "sunny" || words.includes("fair");
  return isFair || FEW.test(words) ? "passing-showers" : "showers";
}

/**
 * A period's icon. Rain in the chosen weather types wins, because Conditions
 * is cloud cover only; then the forecaster's Conditions choice; only issues
 * saved without one fall back to the words, where "no rain" never reads as
 * rain. "Clear" in the words names no sky ("not clear", "will clear by noon").
 * Null when neither a choice nor a known word names the sky.
 */
export function conditionFor(
  summary: string,
  sky?: string,
  weatherTypes = "",
  night = false
): ForecastCondition | null {
  const rainy = (text: string) =>
    RAIN_WORDS.some((word) => text.includes(word)) && !NO_RAIN.test(text);
  const types = weatherTypes.toLowerCase();
  const text = summary.toLowerCase();
  const choices = night ? NIGHT_CHOICES : SKY_CHOICES;
  const chosen = sky ? choices[sky.trim().toLowerCase()] : undefined;
  if (types.includes("thunder")) return "thunderstorms";
  if (rainy(types)) return showersFor(`${types} ${text}`, chosen, night);
  if (chosen) return chosen;
  if (rainy(text)) return showersFor(text, undefined, night);
  if (text.includes("partly")) return "partly-cloudy";
  if (text.includes("sunny") || text.includes("fair")) return "sunny";
  if (text.includes("cloudy") || text.includes("overcast")) return "cloudy";
  return text.includes("cloud") ? "cloudy" : null;
}
/**
 * A temperature tile with its numbers, so the page can show it in the visitor's
 * unit system. `value` is the same text in the default (metric) units.
 */
function temperatureTile(label: string, low: number): Condition {
  const measure: Measure = { quantity: "temperature", low };
  return {
    label,
    measure,
    value: formatMeasure(measure, DEFAULT_UNITS) ?? "Not supplied",
  };
}

/** The midday temperature observed at MBIA, kept apart from the forecast maximum. */
function observationTile(observed: string | undefined): Condition | null {
  const value = observed ? Number(observed) : Number.NaN;
  return Number.isFinite(value)
    ? temperatureTile("Midday observation at MBIA", value)
    : null;
}

function conditions(period: ForecastPeriod): Condition[] {
  const v = period.details ?? {};
  // FastAPI formats structured wind, sea and tides (public units first); use it
  // when present so the site matches the issued PDF.
  if (period.conditions?.length) {
    const tiles: Condition[] = period.conditions.map(
      ({ icon, value, label, quantity, low, high }) => ({
        icon,
        value,
        label,
        ...(quantity && low !== null && low !== undefined
          ? { measure: { quantity, low, high: high ?? null } }
          : {}),
      })
    );
    const observation = observationTile(v.observedTemperature);
    if (!period.period_key && observation) tiles.push(observation);
    return tiles;
  }
  // Without structured tiles the feed sends only the forecaster's words for
  // wind and sea state, so those stay text (no numbers to convert).
  const result: Condition[] = [
    period.high == null
      ? { label: "Max Temp", value: "Not supplied" }
      : temperatureTile("Max Temp", period.high),
    period.low == null
      ? { label: "Min Temp", value: "Not supplied" }
      : temperatureTile("Min Temp", period.low),
    { label: "Wind", value: v.wind || "Not supplied" },
    { label: "Sea State", value: v.seaState || "Not supplied" },
  ];
  for (const [label, key] of [
    ["High Tide", "highTides"],
    ["Low Tide", "lowTides"],
    ["Sunrise", "sunrise"],
    ["Sunset", "sunset"],
  ] as const) {
    if (v[key]) result.push({ label, value: v[key] });
  }
  const observation = observationTile(v.observedTemperature);
  if (!period.period_key && observation) result.push(observation);
  return result;
}
/**
 * Today taken from an outlook day means today's own forecast is not out yet;
 * the API falls back to the newest evening issue and the title says which.
 */
function periodTitle(period: ForecastPeriod, index: number): string {
  if (!period.period_key)
    return PERIOD_TITLES[period.source?.kind ?? ""] ?? "Forecast";
  if (index > 0 || !period.source) return `Forecast for ${period.date}`;
  const issued = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    day: "numeric",
    month: "short",
  }).format(new Date(period.source.issued_at));
  const kind = ISSUE_LABELS[period.source.kind]?.toLowerCase() ?? "earlier";
  return `From the ${issued} ${kind} forecast`;
}
function periodData(period: ForecastPeriod, index: number): ForecastDayData {
  const date = period.date;
  if (!period.source) {
    const summary =
      index === 0
        ? "Awaiting today’s morning forecast"
        : "No published forecast is available for this date.";
    return {
      date,
      high: null,
      low: null,
      conditions: [],
      title: index === 0 ? summary : `Forecast for ${date}`,
      condition: "cloudy",
      summary,
      source: "Awaiting publication",
    };
  }
  const summary = period.details?.summary || "Not supplied";
  return {
    date,
    high: period.high ?? null,
    low: period.low ?? null,
    conditions: conditions(period),
    title: periodTitle(period, index),
    condition: conditionFor(
      summary,
      period.details?.condition,
      period.conditions?.find((tile) => tile.label === "Weather type")?.value,
      !period.period_key && period.source.kind === "evening"
    ),
    summary,
    source: "",
    validTo: period.valid_to,
  };
}
/** Presentation only: the API supplies selected periods and all time boundaries. */
/** The most recent issue time among the periods and today's issues, or null. */
function latestIssuedAt(forecast: PublicForecast): string | null {
  const times = [
    ...forecast.periods.map((period) => period.source?.issued_at),
    ...(forecast.today_issues ?? []).map((issue) => issue.source?.issued_at),
  ].filter((time): time is string => Boolean(time));
  if (times.length === 0) return null;
  return times.reduce((latest, time) =>
    Date.parse(time) > Date.parse(latest) ? time : latest
  );
}

export function weatherFromForecast(forecast: PublicForecast): WeatherSnapshot {
  const days = forecast.periods.map(periodData);
  const observed = forecast.observation;
  const todayIssues: TodayIssue[] = (forecast.today_issues ?? []).flatMap(
    (issue) =>
      issue.source
        ? [
            {
              day: periodData(issue, 0),
              issuedAt: issue.source.issued_at,
              kind: issue.source.kind,
              label: ISSUE_LABELS[issue.source.kind] ?? "Forecast",
            },
          ]
        : []
  );
  return {
    baseDate: forecast.base_date,
    current: null,
    days,
    lastIssuedAt: latestIssuedAt(forecast),
    todayIssues,
    observation: observed
      ? {
          temperature: observed.temperature,
          observedAt: `Reported ${new Intl.DateTimeFormat("en-GB", { timeZone: forecast.timezone ?? "America/Grenada", dateStyle: "medium", timeStyle: "short" }).format(new Date(observed.source.issued_at))} AST`,
        }
      : null,
    label:
      (forecast.periods[0]?.source ? days[0]?.source : undefined) ??
      "Awaiting today’s morning forecast",
  };
}
/** Navigation placeholders during an outage; no forecast selection or sample weather. */
/** Marks the placeholder days built when no forecast can be retrieved. */
export const UNAVAILABLE_SOURCE = "Unavailable";

export function unavailableWeather(): WeatherSnapshot {
  const baseDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Grenada",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const days = Array.from({ length: 5 }, (_, index): ForecastDayData => {
    const date = new Date(`${baseDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + index);
    return {
      date: date.toISOString().slice(0, 10),
      high: null,
      low: null,
      conditions: [],
      condition: "cloudy",
      title: "Forecast unavailable",
      summary: "Weather product information cannot be retrieved right now.",
      source: UNAVAILABLE_SOURCE,
    };
  });
  return {
    baseDate,
    days,
    current: null,
    observation: null,
    todayIssues: [],
    label: "Weather product information cannot be retrieved right now.",
  };
}
