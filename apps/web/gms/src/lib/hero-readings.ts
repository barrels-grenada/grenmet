import type { TideEvent } from "@/lib/almanac";
import { clock12 } from "@/lib/clock";
import type { CurrentConditions } from "@/lib/current-conditions";
import { localTime } from "@/lib/current-conditions";
import type { Condition, ForecastDayData } from "@/lib/forecast-data";
import { UNAVAILABLE_SOURCE } from "@/lib/forecast-selection";
import { sunTimes } from "@/lib/sky";
import type { Measure } from "@/lib/units";
import { DEFAULT_UNITS, formatMeasure } from "@/lib/units";
import type { WeatherCondition } from "@/lib/weather-icons";

/* Condition labels, from FastAPI `presentation.conditions` and older issues. */
const HUMIDITY = /^humidity/iu;
const RAIN_TILE = /^rain$/iu;
const PRESSURE = /^pressure/iu;
const CLOUD_BASE = /^cloud base/iu;
const TIME_SEPARATOR = /,|;| and /u;
const DIGITS = /\d+/u;
const RAIN_CHANCE = /^(chance of rain|rain chance)/iu;
const CLOCK_TIME = /^(\d{1,2})[:.](\d{2})\s*([ap])?/iu;
const WAVE_HEIGHT = /^wave height/iu;
const SEA_STATE = /^sea state/iu;
const SWELL = /^swell/iu;
const SWELL_DETAIL = /^swell · /iu;
const HIGH_TIDE = /^high tide/iu;
const LOW_TIDE = /^low tide/iu;
const SUNRISE = /^sunrise/iu;
const SUNSET = /^sunset/iu;
const VISIBILITY = /^visibility/iu;
/** Observer weather words that explain poor visibility (Saharan dust shows as haze). */
const OBSCURED = /haze|dust|sand|smoke|mist|fog/iu;
const PARTLY = /partly|intervals|mostly sunny/iu;
const SHOWERY = /shower|rain|drizzle|thunder|storm/iu;
const SUNNY = /sun|clear|fair|fine/iu;
const OVERCAST = /overcast|cloudy|cloud|haze|mist|fog/iu;

export type ReadingIcon =
  | "air"
  | "cloud"
  | "dew"
  | "gusts"
  | "humidity"
  | "pressure"
  | "rain"
  | "rainfall"
  | "seas"
  | "sunrise"
  | "sunset"
  | "swell"
  | "temp-high"
  | "temp-low"
  | "tide-high"
  | "tide-low"
  | "uv"
  | "visibility"
  | "wind";

/**
 * Shown for a reading no real feed supplies yet; never a placeholder figure.
 * The grid draws a dash for it and reads this text to screen readers.
 */
export const NOT_AVAILABLE = "Not available yet";

export type PressureTrend = "falling" | "rising" | "steady";

/** One icon · value · label item in the sky hero's reading grid. */
export interface Reading {
  /** Small qualifier under the value, e.g. "Moderate" under a wave height. */
  detail?: string;
  icon: ReadingIcon;
  label: string;
  /** The numbers behind `value` (WMO units), so the grid can follow the unit switch. */
  measures?: Measure[];
  /** Neutral level word, e.g. "Good"; never a hazard colour. */
  tag?: string;
  /** Pressure tendency, drawn as an arrow beside the value. */
  trend?: PressureTrend;
  /** True when no real source supplies this reading yet. */
  unavailable?: boolean;
  value: string;
}

/** A reading from measures; `value` is the same text in the default units. */
function measured(
  icon: ReadingIcon,
  label: string,
  measures: Measure[],
  extra: Partial<Reading> = {}
): Reading | null {
  const texts = measures.map((measure) =>
    formatMeasure(measure, DEFAULT_UNITS)
  );
  if (texts.some((text) => text === null)) return null;
  return { ...extra, icon, label, measures, value: texts.join(" · ") };
}

/** A tile's reading: its numbers when it has them, otherwise its text. */
function fromTile(
  icon: ReadingIcon,
  label: string,
  tile: Condition,
  extra: Partial<Reading> = {}
): Reading {
  return (
    (tile.measure && measured(icon, label, [tile.measure], extra)) || {
      ...extra,
      icon,
      label,
      value: tile.value,
    }
  );
}

/** Sunrise and sunset computed for a calendar day, as Grenada clock times. */
function computedSun(
  isoDate: string
): { sunrise: string; sunset: string } | null {
  if (Number.isNaN(Date.parse(`${isoDate}T12:00:00Z`))) return null;
  const { sunrise, sunset } = sunTimes(isoDate);
  return {
    sunrise: localTime(sunrise.toISOString()),
    sunset: localTime(sunset.toISOString()),
  };
}

/**
 * The Now tab's panel: the measured readings the card above does not show
 * (it carries the temperature, sky, feels like, wind and gusts, and today's
 * highest and lowest). In reading order: humidity and dew point, pressure and
 * visibility, cloud base and rain. Only what the register recorded appears;
 * a missing reading is left out, never shown as a dash (owner, 29 Oct 2026).
 */
export function nowReadings(current: CurrentConditions): Reading[] {
  const tile = (pattern: RegExp) =>
    [...current.primary, ...current.extra].find((item) =>
      pattern.test(item.label)
    );
  const humidity = tile(HUMIDITY);
  const pressure = tile(PRESSURE);
  const visibility = tile(VISIBILITY);
  const cloudBase = tile(CLOUD_BASE);
  const rain = tile(RAIN_TILE);
  const rows: Reading[] = [];
  if (humidity)
    rows.push({ icon: "humidity", label: "Humidity", value: humidity.value });
  if (current.dewPoint !== null) {
    const dew = measured("dew", "Dew point", [
      { bare: true, low: current.dewPoint, places: 0, quantity: "temperature" },
    ]);
    if (dew) rows.push(dew);
  }
  if (pressure)
    rows.push(
      fromTile("pressure", "Pressure", pressure, {
        trend: current.pressureTrend ?? undefined,
      })
    );
  if (visibility) {
    // Dust and haze show in the observer's weather words, not as a number.
    const why = current.weather && OBSCURED.test(current.weather);
    rows.push(
      fromTile("visibility", "Visibility", visibility, {
        detail: why ? (current.weather ?? undefined) : undefined,
      })
    );
  }
  if (cloudBase)
    rows.push(
      fromTile("cloud", "Cloud base", cloudBase, { detail: cloudBase.detail })
    );
  if (rain)
    // The register records rain every 6 hours; say over how long.
    rows.push(
      fromTile("rain", rain.detail ? `Rain, ${rain.detail}` : "Rain", rain)
    );
  return rows;
}

/** True when the day carries an issued forecast (not an outage or gap). */
export function isIssued(day: ForecastDayData): boolean {
  if (day.source === UNAVAILABLE_SOURCE) return false;
  return day.conditions.length > 0 || day.high !== null || day.low !== null;
}

const find = (conditions: Condition[], pattern: RegExp) =>
  conditions.find((item) => pattern.test(item.label));

function percent(value: string | undefined): number | null {
  const match = value?.match(DIGITS);
  return match ? Number(match[0]) : null;
}

/**
 * The issued chance of rain as shown: "Low", "Medium" or "High" (since 23
 * October 2026) or an older issue's percentage such as "40%"; null when the
 * day carries none.
 */
export function rainChance(day: ForecastDayData): string | null {
  if (!isIssued(day)) return null;
  const value = find(day.conditions, RAIN_CHANCE)?.value?.trim();
  if (!value) return null;
  const share = percent(value);
  return share === null ? value : `${share}%`;
}

/** Whether a tide on this day comes from the tide table, not from the forecaster. */
export function showsTableTides(day: ForecastDayData): boolean {
  if ((day.tides ?? []).length === 0) return false;
  const issued = (pattern: RegExp) =>
    day.conditions.some(
      (item) => pattern.test(item.label) && item.value.trim()
    );
  return !(issued(HIGH_TIDE) && issued(LOW_TIDE));
}

/** Times of one kind of tide: as issued, else from the tide table of that day. */
function tideTimes(
  day: ForecastDayData,
  pattern: RegExp,
  kind: TideEvent["event_type"]
): string[] {
  const issued = day.conditions
    .filter((item) => pattern.test(item.label))
    .flatMap((item) => item.value.split(TIME_SEPARATOR))
    .map((time) => time.trim())
    .filter(Boolean);
  const times =
    issued.length > 0
      ? issued
      : (day.tides ?? [])
          .filter((turn) => turn.event_type === kind)
          .map((turn) => localTime(turn.time_local));
  return times;
}

/** Minutes between a clock time and noon; a time that cannot be read comes last. */
function fromNoon(time: string): number {
  const match = CLOCK_TIME.exec(time);
  if (!match) return Number.POSITIVE_INFINITY;
  const isAfternoon = match[3]?.toLowerCase() === "p";
  const hour = isAfternoon ? (Number(match[1]) % 12) + 12 : Number(match[1]);
  return Math.abs(hour * 60 + Number(match[2]) - 720);
}

const waiting = (icon: ReadingIcon, label: string): Reading => ({
  icon,
  label,
  unavailable: true,
  value: NOT_AVAILABLE,
});

function tideReading(
  day: ForecastDayData,
  icon: "tide-high" | "tide-low"
): Reading {
  const isHigh = icon === "tide-high";
  const label = isHigh ? "High tide" : "Low tide";
  const times = tideTimes(
    day,
    isHigh ? HIGH_TIDE : LOW_TIDE,
    isHigh ? "HIGH" : "LOW"
  );
  if (times.length === 0) return waiting(icon, label);
  // One line per reading: of two tides, the one people are up for. The Tides
  // page lists every tide of the week.
  const byDay = times.toSorted((a, b) => fromNoon(a) - fromNoon(b))[0] ?? "";
  return {
    icon,
    label: times.length > 1 ? `${label} by day` : label,
    value: clock12(byDay),
  };
}

/**
 * A forecast day's panel: the same six readings in the same places on every
 * day, so nothing moves when a visitor steps through the week (owner, 23 Dec
 * 2026; until then a missing reading was left out). Sun times are computed and
 * tides come from the tide table, so both are known for a day without a
 * forecast; seas and swell wait for the forecaster and show a dash. The card
 * above carries the high and low, sky, chance of rain, wind and gusts.
 */
export function dayReadings(day: ForecastDayData): Reading[] {
  const c = day.conditions;
  const sun = computedSun(day.date);
  const sunrise = find(c, SUNRISE)?.value ?? sun?.sunrise;
  const sunset = find(c, SUNSET)?.value ?? sun?.sunset;
  const waves = find(c, WAVE_HEIGHT);
  const sea = find(c, SEA_STATE);
  const lead = waves ?? sea;
  // FastAPI: value "1.4 m", label "Swell · NE every 9 s"; or the text alone.
  const swell = find(c, SWELL);
  return [
    sunrise
      ? { icon: "sunrise", label: "Sunrise", value: clock12(sunrise) }
      : waiting("sunrise", "Sunrise"),
    sunset
      ? {
          icon: "sunset",
          label: "Sunset",
          value: clock12(sunset, { afternoon: true }),
        }
      : waiting("sunset", "Sunset"),
    tideReading(day, "tide-high"),
    tideReading(day, "tide-low"),
    lead
      ? fromTile("seas", waves && sea ? sea.value : "Seas", lead)
      : waiting("seas", "Seas"),
    swell
      ? fromTile("swell", "Swell from", swell, {
          detail: SWELL_DETAIL.test(swell.label)
            ? swell.label.replace(SWELL_DETAIL, "")
            : undefined,
        })
      : waiting("swell", "Swell from"),
  ];
}

/** The sky picture for an observer's weather words, e.g. "Light shower". */
export function skyFromWords(words: string | null): WeatherCondition {
  if (!words) return "cloudy";
  if (SHOWERY.test(words)) return "showers";
  if (PARTLY.test(words)) return "partly-cloudy";
  if (OVERCAST.test(words) && SUNNY.test(words)) return "partly-cloudy";
  if (SUNNY.test(words)) return "sunny";
  return "cloudy";
}
