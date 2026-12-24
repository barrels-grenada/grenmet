import type { PublicObservation } from "@barrelsgd/api-client";
import type { Condition } from "@/lib/forecast-data";
import type { Measure } from "@/lib/units";
import { DEFAULT_UNITS, formatMeasure } from "@/lib/units";

/** Freshness limits and their wording live in `@/lib/freshness`. */

export interface CurrentConditions {
  dewPoint: number | null;
  /** Shown only in the "More readings" fold on phones. */
  extra: Condition[];
  /** Relative humidity, %; feeds the feels-like figure. */
  humidity: number | null;
  observedAt: string;
  /**
   * Size of the pressure change over three hours, hPa, when the observer
   * recorded a trend other than steady. A number, so each page can show it in
   * the visitor's unit system.
   */
  pressureChangeHpa: number | null;
  /** Pressure tendency over three hours, when the observer recorded one. */
  pressureTrend: "falling" | "rising" | "steady" | null;
  /** Four headline readings: wind, pressure, rain, humidity. */
  primary: Condition[];
  provisional: boolean;
  temperature: number | null;
  weather: string | null;
}

/** Marks a tile whose value comes from an hour that is not accepted yet. */
export const PROVISIONAL = "provisional";

const TREND: Record<string, string> = {
  rising: "Rising",
  steady: "Steady",
  falling: "Falling",
};

/** A condition whose text is the default-unit rendering of its measure. */
function measured(
  tile: Omit<Condition, "measure" | "value">,
  measure: Measure
): Condition | null {
  const value = formatMeasure(measure, DEFAULT_UNITS);
  return value === null ? null : { ...tile, measure, value };
}

/** The day's highest or lowest, or when its first reading is while that is to come. */
function dayExtreme(
  tile: Pick<Condition, "icon" | "label">,
  celsius: number | null | undefined,
  provisional: boolean | undefined,
  dueAt: string | null | undefined
): Condition | null {
  if (celsius != null) {
    return measured(
      { ...tile, detail: provisional ? PROVISIONAL : undefined },
      { quantity: "temperature", low: celsius, places: 0 }
    );
  }
  return dueAt
    ? { ...tile, value: `first reading at ${localTime(dueAt)}` }
    : null;
}

function wind(o: PublicObservation): Condition | null {
  if (o.wind_calm) return { icon: "wind", label: "Wind", value: "Calm" };
  if (o.wind_speed_kt == null) return null;
  // The speed is shown once, in the visitor's unit system; no knots repeat.
  return measured(
    { icon: "wind", label: "Wind" },
    {
      quantity: "speed",
      low: o.wind_speed_kt,
      prefix: o.wind_direction ? `${o.wind_direction} ` : undefined,
    }
  );
}

/** The three-hour change in hPa; the trend word carries its direction. */
function pressureChange(o: PublicObservation): number | null {
  if (o.pressure_change_hpa == null || o.pressure_trend === "steady") {
    return null;
  }
  return Math.abs(o.pressure_change_hpa);
}

function pressure(o: PublicObservation): Condition | null {
  if (o.msl_pressure_hpa == null) return null;
  const trend = o.pressure_trend ? TREND[o.pressure_trend] : null;
  return measured(
    {
      icon: "gauge",
      label: "Pressure",
      detail: trend ?? undefined,
    },
    { quantity: "pressure", low: o.msl_pressure_hpa }
  );
}

function rain(o: PublicObservation): Condition | null {
  if (o.rain_mm == null) return null;
  const tile = {
    icon: "umbrella",
    label: "Rain",
    detail: o.rain_period_hours ? `last ${o.rain_period_hours} h` : undefined,
  };
  return o.rain_trace
    ? { ...tile, value: "Trace" }
    : measured(tile, { quantity: "rain", low: o.rain_mm });
}

/** Whole metres for a cloud base band: "600–1000 m up", or "2500 m or higher". */
function cloudBase(o: PublicObservation): Condition | null {
  if (o.cloud_base_min_m == null) return null;
  const tile = { icon: "cloud", label: "Cloud base" };
  if (o.cloud_base_max_m == null) {
    return measured(
      { ...tile, detail: "or higher" },
      { quantity: "height", low: o.cloud_base_min_m, places: 0 }
    );
  }
  return measured(tile, {
    quantity: "height",
    low: o.cloud_base_min_m,
    high: o.cloud_base_max_m,
    places: 0,
  });
}

/** Public tiles for the latest register reading; missing values drop out. */
export function currentConditions(o: PublicObservation): CurrentConditions {
  const primary = [
    wind(o),
    pressure(o),
    rain(o),
    o.relative_humidity == null
      ? null
      : {
          icon: "droplets",
          label: "Humidity",
          value: `${o.relative_humidity}%`,
        },
  ].filter((tile): tile is Condition => tile !== null);
  const extra: Condition[] = [];
  if (o.cloud) extra.push({ icon: "cloud", label: "Cloud", value: o.cloud });
  for (const tile of [
    o.rain_24h_mm == null
      ? null
      : measured(
          { icon: "umbrella", label: "Rain, 24 h" },
          { quantity: "rain", low: o.rain_24h_mm }
        ),
    o.wind_gust_kt == null
      ? null
      : measured(
          { icon: "wind", label: "Gusts" },
          { quantity: "speed", low: o.wind_gust_kt }
        ),
    o.visibility_km == null
      ? null
      : measured(
          { icon: "eye", label: "Visibility" },
          { quantity: "distance", low: o.visibility_km }
        ),
    cloudBase(o),
    dayExtreme(
      { icon: "thermometer-sun", label: "Highest today" },
      o.max_temperature_c,
      o.max_temperature_provisional,
      o.max_temperature_due_at
    ),
    dayExtreme(
      { icon: "thermometer-snowflake", label: "Lowest today" },
      o.min_temperature_c,
      o.min_temperature_provisional,
      o.min_temperature_due_at
    ),
  ])
    if (tile) extra.push(tile);
  return {
    dewPoint: o.dew_point_c ?? null,
    extra,
    humidity: o.relative_humidity ?? null,
    observedAt: o.observed_at,
    pressureChangeHpa: pressureChange(o),
    pressureTrend: o.pressure_trend ?? null,
    primary,
    provisional: o.status !== "accepted",
    temperature: o.temperature_c ?? null,
    weather: o.weather ?? null,
  };
}

/** "13:00" in Grenada time. */
export function localTime(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(parseGrenadaTime(iso)));
}

/** "18 Oct, 13:00 AST": a date and time in Grenada time. */
export function localDateTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    day: "numeric",
    month: "short",
  }).format(new Date(parseGrenadaTime(iso)));
  return `${parts}, ${localTime(iso)} AST`;
}

/** "18 Oct": the calendar day of an ISO time, in Grenada time. */
export function localDay(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    day: "numeric",
    month: "short",
  }).format(new Date(parseGrenadaTime(iso)));
}

/** "Wed": the weekday of an ISO time, in Grenada time. */
export function localWeekday(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    weekday: "short",
  }).format(new Date(parseGrenadaTime(iso)));
}

const GRENADA_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Grenada",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** True when `iso` falls on a different Grenada calendar day than `now`. */
export function isOtherGrenadaDay(
  iso: string,
  now: Date = new Date()
): boolean {
  const time = parseGrenadaTime(iso);
  if (Number.isNaN(time)) {
    return true;
  }
  return GRENADA_DAY.format(time) !== GRENADA_DAY.format(now);
}

const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/iu;

/**
 * Milliseconds for an ISO time. GMS forms store Grenada wall-clock times with
 * no offset ("2026-10-18T06:00"); Grenada is UTC-4 all year, so read those as AST.
 * An unreadable time is NaN.
 */
export function parseGrenadaTime(iso: string): number {
  const hasZone = HAS_ZONE.test(iso);
  return new Date(hasZone ? iso : `${iso}-04:00`).getTime();
}
