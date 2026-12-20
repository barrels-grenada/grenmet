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

/**
 * Rain in (from, to]. Each step holds the accumulation over (previous step,
 * this step]; a step that straddles an edge is prorated by the overlap, which
 * assumes even rain within the step. The first step has no known start, so it
 * is treated as starting at `from`: it counts in full when it falls inside
 * (from, to], is prorated when it ends after `to`, and is dropped when it is
 * at or before `from`. `times` are assumed sorted ascending. A NaN time or a
 * non-finite value skips that step (and, for a NaN time, the step after it).
 */
export function rainBetween(
  times: readonly number[],
  values: readonly Nullable[],
  from: number,
  to: number
): Nullable {
  let total = 0;
  let seen = false;
  times.forEach((end, i) => {
    const value = values[i] ?? null;
    if (value === null || !Number.isFinite(value)) return;
    const start = i === 0 ? from : (times[i - 1] ?? from);
    if (i === 0 && end <= from) return;
    const overlap = Math.min(end, to) - Math.max(start, from);
    if (!(overlap > 0 && end > start)) return;
    total += value * (overlap / (end - start));
    seen = true;
  });
  return seen ? Math.round(total * 10) / 10 : null;
}

/**
 * Reduce a stored model run: the step in force at `now` (the reading), and the
 * steps from `now` to `now + hours` (the window). Steps are whatever the model
 * stores (hourly early on, coarser later). Winds and gusts stay as stored;
 * only rain is prorated (see `rainBetween`).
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
  const rainMm = rainBetween(times, series.precipitation_mm, now, end);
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
