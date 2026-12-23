import type { PublicMonthSummary } from "@barrelsgd/api-client";
import type { Quantity } from "@/lib/units";

export interface MonthStat {
  detail: string;
  label: string;
  /** The number behind `value` (WMO unit), so the card follows the unit switch. */
  measure?: { quantity: Quantity; value: number | null };
  /** Days are missing behind the figure; its detail must stay in view. */
  partial?: boolean;
  unit: string;
  /** null when the register has not reported it; shown as "Not reported yet", never 0. */
  value: string | null;
}

export type MonthGroupKey = "rain" | "temperature" | "wind" | "dry";

export interface MonthGroup {
  key: MonthGroupKey;
  name: string;
  /** Why the card shows no figures; `stats` is empty then. */
  notice?: string;
  stats: [MonthStat, MonthStat] | [];
}

export interface MonthStats {
  groups: MonthGroup[];
  /** Time of the newest register reading behind the figures (ISO). */
  lastObservationAt: string;
  provisional: boolean;
  station: string;
}

const day = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    day: "numeric",
    month: "long",
  }).format(new Date(iso));

/** "on 3 October", or a plain note when the register has no such reading. */
const on = (iso: string | null | undefined) =>
  iso ? `on ${day(iso)}` : "Not reported yet";

const text = (value: number | null | undefined, digits?: number) =>
  value == null ? null : value.toFixed(digits);

const count = (value: number | null | undefined) =>
  value == null ? null : String(value);

const days = (value: number | null | undefined) =>
  value === 1 ? "day" : "days";

/** A plain calendar date (YYYY-MM-DD) as "3 October". */
const calendarDay = (value: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
  }).format(new Date(`${value}T12:00:00Z`));

const POINT_WORDS: Record<string, string> = {
  N: "north",
  NE: "north-east",
  E: "east",
  SE: "south-east",
  S: "south",
  SW: "south-west",
  W: "west",
  NW: "north-west",
};

/** The longest dry spell's dates, or a plain note when the register has none. */
function spellRange(
  start: string | null | undefined,
  end: string | null | undefined
): string {
  if (!(start && end)) return "Not reported yet";
  if (start === end) return calendarDay(start);
  const [first, last] = [calendarDay(start), calendarDay(end)];
  // One month is named once: "17 to 23 December".
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${sameMonth ? first.split(" ")[0] : first} to ${last}`;
}

function windDirection(point: string | null | undefined): string {
  if (!point) return "Direction not reported yet";
  return `Mostly from the ${POINT_WORDS[point] ?? point}`;
}

function currentSpellDetail(
  current: number | null,
  thresholdMm: number | null | undefined
): string {
  if (current === 0) return "It rained on the latest day";
  return `under ${thresholdMm ?? 1} mm a day`;
}

/**
 * Rain days that may be missing before the dry spells are withheld. A finished
 * month follows the monthly limit of the climate indices
 * (`eregister/climate_indices.py`), which is meant for a whole month: in a
 * month of five days it would accept two reports. A running month may lack one
 * day, because the total of today arrives in the morning.
 */
const MAX_MISSING_FINAL = 3;
const MAX_MISSING_RUNNING = 1;

/**
 * Days of the month so far. The API counts one day too many once the month is
 * over (31 in September), so the calendar is the limit.
 */
function daysElapsed(summary: PublicMonthSummary): number {
  const [year = 0, month = 0] = summary.month.split("-").map(Number);
  const inMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Math.min(summary.days_elapsed, inMonth);
}

function drySpells(
  summary: PublicMonthSummary,
  final: boolean,
  reported: string
): MonthGroup {
  const group = { key: "dry", name: "Dry spells" } as const;
  const missing = daysElapsed(summary) - summary.rain_report_days;
  const allowed = final ? MAX_MISSING_FINAL : MAX_MISSING_RUNNING;
  if (summary.rain_report_days === 0 || missing > allowed) {
    return {
      ...group,
      notice: `Too few rain reports to show spells. ${reported}.`,
      stats: [],
    };
  }
  const longest = summary.longest_dry_spell_days ?? null;
  const current = summary.current_dry_spell_days ?? null;
  // A day without a report ends a spell, so the real one may be longer.
  const rests = (detail: string) =>
    missing > 0 ? `${detail}; ${reported}` : detail;
  return {
    ...group,
    stats: [
      {
        label: "Longest dry spell",
        value: count(longest),
        unit: days(longest),
        detail: rests(
          spellRange(
            summary.longest_dry_spell_start,
            summary.longest_dry_spell_end
          )
        ),
        partial: missing > 0,
      },
      {
        label: final ? "Dry spell at month end" : "Current dry spell",
        value: count(current),
        unit: days(current),
        detail: rests(
          currentSpellDetail(current, summary.dry_day_threshold_mm)
        ),
        partial: missing > 0,
      },
    ],
  };
}

/**
 * Month figures for the homepage as four cards, one per weather parameter
 * (owner, 1 Nov 2026): rainfall, temperature, wind and dry spells, straight
 * from the register summary. Unreported figures stay null so the card says
 * so instead of showing a made-up number. No 1991-2020 normals yet: the
 * comparison line waits for GMS's normals.
 */
export function monthStats(
  summary: PublicMonthSummary,
  /** A finished month (shown until the 5th): no "so far" or "current". */
  final = false
): MonthStats {
  const reported = `${summary.rain_report_days} of ${daysElapsed(summary)} days reported`;
  return {
    station: summary.station_name || "MBIA",
    lastObservationAt: summary.last_observation_at,
    provisional: summary.provisional,
    groups: [
      {
        key: "rain",
        name: "Rainfall",
        stats: [
          {
            label: final ? "Total" : "Total so far",
            measure: { quantity: "rain", value: summary.rainfall_mm ?? null },
            value:
              summary.rainfall_mm == null ? null : String(summary.rainfall_mm),
            unit: "mm",
            detail: reported,
            partial: summary.rain_report_days < daysElapsed(summary),
          },
          {
            label: "Heavy rain days",
            value: count(summary.heavy_rain_days),
            unit: days(summary.heavy_rain_days),
            detail: `with ${summary.heavy_rain_threshold_mm ?? 10} mm or more`,
          },
        ],
      },
      {
        key: "temperature",
        name: "Temperature",
        stats: [
          {
            label: "Hottest",
            measure: {
              quantity: "temperature",
              value: summary.max_temperature_c ?? null,
            },
            value: text(summary.max_temperature_c, 1),
            unit: "°C",
            detail: on(summary.max_temperature_at),
          },
          {
            label: "Coolest",
            measure: {
              quantity: "temperature",
              value: summary.min_temperature_c ?? null,
            },
            value: text(summary.min_temperature_c, 1),
            unit: "°C",
            detail: on(summary.min_temperature_at),
          },
        ],
      },
      {
        key: "wind",
        name: "Wind",
        stats: [
          {
            label: "Average wind",
            measure: { quantity: "speed", value: summary.mean_wind_kt ?? null },
            value: text(summary.mean_wind_kt, 0),
            unit: "kn",
            detail: windDirection(summary.prevailing_wind_direction),
          },
          {
            label: "Strongest gust",
            measure: { quantity: "speed", value: summary.max_gust_kt ?? null },
            value: count(summary.max_gust_kt),
            unit: "kn",
            detail: on(summary.max_gust_at),
          },
        ],
      },
      drySpells(summary, final, reported),
    ],
  };
}

/**
 * Which month the homepage shows: the month so far from the 5th, before that
 * the previous month in full (owner, 1 Nov 2026). Grenada dates; `month` is
 * the API's YYYY-MM.
 */
export function dataMonth(now = new Date()): {
  label: string;
  month: string;
  previous: boolean;
} {
  const local = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  const previous = local.getUTCDate() < 5;
  const year = local.getUTCFullYear();
  const index = local.getUTCMonth() - (previous ? 1 : 0);
  const shown = new Date(Date.UTC(year, index, 15));
  const month = shown.toISOString().slice(0, 7);
  const name = new Intl.DateTimeFormat("en-GB", {
    month: "long",
    timeZone: "UTC",
  }).format(shown);
  return {
    month,
    previous,
    label: previous ? `${name} at MBIA` : `${name} so far at MBIA`,
  };
}
