import type { Nullable } from "@/lib/chart";

/** The point the overview leads with: Maurice Bishop International (TGPY). */
export const HOME_POINT_KEY = "mbia";

/** Hours of model guidance the overview shows. */
export const OVERVIEW_HOURS = 12;

const MS_TO_KT = 1.943_844;
const HOUR_MS = 3_600_000;
const MAX_STEP_MS = 6 * HOUR_MS;

export function msToKnots(value: number): number {
  return Math.round(value * MS_TO_KT);
}

/** TGPY first when the catalogue has it, otherwise the first point. */
export function pickHomePoint<T extends { key: string }>(
  points: readonly T[]
): T | undefined {
  return points.find((p) => p.key === HOME_POINT_KEY) ?? points[0];
}

interface SeriesInput {
  cloud_cover_pct: readonly Nullable[];
  mslp_hpa: readonly Nullable[];
  precipitation_mm: readonly Nullable[];
  temperature_c: readonly Nullable[];
  valid_times: readonly string[];
  wind_direction_deg: readonly Nullable[];
  wind_gust_ms: readonly Nullable[];
  wind_speed_ms: readonly Nullable[];
}

export interface HourRow {
  /** Gust in knots, never below the mean wind. */
  gustKt: Nullable;
  /** Grenada local hour, "00" to "23". */
  hour: string;
  time: number;
  windKt: Nullable;
}

export interface OverviewSummary {
  /** Hours shown, oldest first. Empty when the run holds nothing in range. */
  hours: HourRow[];
  /** Strongest gust (or wind when no gusts) and when it falls. */
  peak: { kt: number; time: number } | null;
  /** Total rain over the window, mm; null when the model has no values. */
  rainMm: Nullable;
  /** The step in force at `now` (or the next one): the model "now" reading. */
  start: {
    directionDeg: Nullable;
    gustKt: Nullable;
    temperatureC: Nullable;
    time: number;
    windKt: Nullable;
  } | null;
}

const hourFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hour12: false,
  timeZone: "America/Grenada",
});

function at(values: readonly Nullable[], index: number): Nullable {
  return values[index] ?? null;
}

function kt(value: Nullable): Nullable {
  return value === null ? null : msToKnots(value);
}

/** Index of the step in force at `now`, else the next one; -1 when none. */
function startIndex(times: readonly number[], now: number): number {
  let current = -1;
  times.forEach((time, index) => {
    if (time <= now) current = index;
  });
  // A step older than the longest model step is stale, not "in force".
  const stale = current !== -1 && now - (times[current] ?? now) > MAX_STEP_MS;
  return current === -1 || stale
    ? times.findIndex((time) => time > now)
    : current;
}

function buildRow(series: SeriesInput, index: number, time: number): HourRow {
  const wind = kt(at(series.wind_speed_ms, index));
  const rawGust = kt(at(series.wind_gust_ms, index));
  const gustKt =
    rawGust !== null && wind !== null ? Math.max(rawGust, wind) : rawGust;
  return { gustKt, hour: hourFormat.format(time), time, windKt: wind };
}

function strongest(rows: readonly HourRow[]): OverviewSummary["peak"] {
  let peak: OverviewSummary["peak"] = null;
  for (const row of rows) {
    const value = row.gustKt ?? row.windKt;
    if (value !== null && (peak === null || value > peak.kt)) {
      peak = { kt: value, time: row.time };
    }
  }
  return peak;
}

function totalRain(values: readonly Nullable[]): Nullable {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return Math.round(present.reduce((sum, v) => sum + v, 0) * 10) / 10;
}

/**
 * Reduce a stored model run: the step in force at `now` (the reading), and the
 * steps from `now` to `now + hours` (the window). Steps are whatever the model stores (hourly early on,
 * coarser later); values stay as stored, nothing is interpolated.
 */
export function summariseRun(
  series: SeriesInput,
  now: number,
  hours = OVERVIEW_HOURS
): OverviewSummary {
  const times = series.valid_times.map((t) => Date.parse(t));
  const first = startIndex(times, now);
  if (first === -1) return { hours: [], peak: null, rainMm: null, start: null };

  const end = now + hours * HOUR_MS;
  const indices = times
    .map((time, index) => ({ index, time }))
    .filter(({ time }) => time >= now && time <= end)
    .map(({ index }) => index);
  const rows = indices.map((i) => buildRow(series, i, times[i] ?? now));
  // Precipitation is accumulated over the interval ending at each step, so a
  // step after `now` counts in full; one at or before `now` ended already.
  const rainMm = totalRain(
    indices
      .filter((i) => (times[i] ?? 0) > now)
      .map((i) => at(series.precipitation_mm, i))
  );
  const current = buildRow(series, first, times[first] ?? now);
  return {
    hours: rows,
    peak: strongest(rows),
    rainMm,
    start: {
      directionDeg: at(series.wind_direction_deg, first),
      gustKt: current.gustKt,
      temperatureC: at(series.temperature_c, first),
      time: current.time,
      windKt: current.windKt,
    },
  };
}
