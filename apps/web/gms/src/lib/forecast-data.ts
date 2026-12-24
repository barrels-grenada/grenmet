import type { TideEvent } from "@/lib/almanac";
import type { CurrentConditions } from "@/lib/current-conditions";
import type { Measure } from "@/lib/units";
import type { ForecastCondition } from "@/lib/weather-icons";
export interface Condition {
  /** Secondary line under the value, e.g. knots under mph. */
  detail?: string;
  /** Lucide icon name from the forecast feed; older data falls back to the label. */
  icon?: string;
  label: string;
  /**
   * The numbers behind `value` (WMO units) for a measurement, so a pass can show
   * them in the visitor's unit system. `value` is the same text in the default units.
   */
  measure?: Measure;
  value: string;
}
export interface DayForecast {
  /** Null when the forecast names no sky: show no word and no picture. */
  condition: ForecastCondition | null;
  high: number | null;
  low: number | null;
}
export interface ForecastDayData extends DayForecast {
  conditions: Condition[];
  date: string;
  source: string;
  summary: string;
  /** The day's turns in the tide table, known before a forecast is issued. */
  tides?: TideEvent[];
  title?: string;
  /**
   * When the forecast stops being in effect (the API's `valid_to`, Grenada
   * wall-clock or ISO). Absent for placeholder days; a missing value reads as
   * "validity not supplied", never as current.
   */
  validTo?: string | null;
}
export interface TodayIssue {
  day: ForecastDayData;
  /** UTC ISO time of the issue slot (07:00, 12:00 or 18:00 AST). */
  issuedAt: string;
  kind: string;
  label: string;
}
export interface WeatherSnapshot {
  baseDate: string;
  /** Latest register reading at MBIA; null when none or not this place. */
  current: CurrentConditions | null;
  days: ForecastDayData[];
  label: string;
  /**
   * The latest issue time across the forecast (UTC ISO), even when today has
   * no issue yet. Null or absent when no issue time is known.
   */
  lastIssuedAt?: string | null;
  /** Midday product temperature; the fallback when no register reading. */
  observation: { temperature: number; observedAt: string } | null;
  /**
   * When the forecast shown for today was issued (`days[0]`), also when it is
   * the outlook of an earlier issue. Absent when the feed gives no time.
   */
  todayIssuedAt?: string;
  /** Today's issues, oldest first; the last is `days[0]`. */
  todayIssues: TodayIssue[];
}
export const REFERENCE_DATE = "2026-09-08";
function conditions(
  high: string,
  low: string,
  wind: string,
  seas: string,
  sunrise: string,
  sunset: string
): Condition[] {
  return [
    { label: "Max Temp", value: high },
    { label: "Min Temp", value: low },
    { label: "Wind", value: wind },
    { label: "Sea State", value: seas },
    { label: "Sunrise", value: sunrise },
    { label: "Sunset", value: sunset },
  ];
}
export const REFERENCE_WEATHER: WeatherSnapshot = {
  baseDate: REFERENCE_DATE,
  current: null,
  todayIssues: [],
  label:
    "Supplied GMS reports · 8 September 2026 · Evening issue 6 p.m. AST. Not a live observation feed.",
  observation: {
    temperature: 31.9,
    observedAt: "8 September 2026, 12:00 p.m. AST",
  },
  days: [
    {
      date: "2026-09-08",
      condition: "showers",
      high: 32.5,
      low: 24.5,
      source: "Midday temperatures; evening conditions · 8 September",
      summary:
        "Tonight: partly cloudy to cloudy with showers, heavy at times, and isolated thunder. Low chance of flash flooding; Small Craft Advisory in the evening report.",
      conditions: [
        ...conditions(
          "32.5°C",
          "24.5°C",
          "ENE–ESE, 12–22 mph; gustier in showers",
          "Moderate; waves 5–7 ft in open water",
          "5:56 a.m.",
          "6:12 p.m."
        ),
        { label: "High Tide", value: "2:15 p.m. (midday report)" },
        { label: "Low Tide", value: "6:00 p.m. (midday report)" },
      ],
    },
    {
      date: "2026-09-09",
      condition: "showers",
      high: 31.5,
      low: 24.5,
      source: "8 September evening report",
      summary:
        "Partly cloudy to cloudy and windy, with light to moderate showers and possible isolated thunder.",
      conditions: conditions(
        "31.5°C",
        "24.5°C",
        "ENE–ESE, 14–24 mph; gustier in showers",
        "Moderate; waves 5–7 ft; NE–E swells",
        "5:56 a.m.",
        "6:12 p.m."
      ),
    },
    {
      date: "2026-09-10",
      condition: "showers",
      high: 31,
      low: 24.5,
      source: "8 September evening report",
      summary:
        "Partly cloudy to cloudy and breezy, with light to moderate showers and possible isolated thunder. Small Craft Advisory in this outlook.",
      conditions: conditions(
        "31.0°C",
        "24.5°C",
        "ENE–ESE, 13–23 mph; higher gusts at times",
        "Moderate; waves 5–7 ft in open water",
        "5:56 a.m.",
        "6:11 p.m."
      ),
    },
    {
      date: "2026-09-11",
      condition: "partly-cloudy",
      high: 32.5,
      low: 24.5,
      source: "8 September evening report",
      summary:
        "Partly cloudy and breezy with brief, light to moderate showers.",
      conditions: conditions(
        "32.5°C",
        "24.5°C",
        "ENE–ESE, 13–23 mph",
        "Moderate; waves 4–6 ft in open water",
        "5:56 a.m.",
        "6:10 p.m."
      ),
    },
    {
      date: "2026-09-12",
      condition: "cloudy",
      high: null,
      low: null,
      source: "No fourth-day values supplied",
      summary:
        "The new evening form supports this fourth day. The supplied report does not contain its forecast.",
      conditions: [
        {
          label: "Forecast",
          value: "No issued data supplied for 12 September",
        },
      ],
    },
  ],
};
export const DAY_FORECASTS = REFERENCE_WEATHER.days;
export const DAY_CONDITIONS = REFERENCE_WEATHER.days.map(
  (day) => day.conditions
);
export const TODAY_CONDITIONS = DAY_CONDITIONS[0];
export { weatherFromForecast } from "@/lib/forecast-selection";
