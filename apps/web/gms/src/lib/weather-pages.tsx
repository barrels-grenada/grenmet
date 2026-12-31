import type {
  PublicObservation,
  PublicPublishedProduct,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { Measure } from "@/components/measure";
import { relativeDay } from "@/lib/clock";
import { currentConditions, localTime } from "@/lib/current-conditions";
import type { Condition, ForecastDayData } from "@/lib/forecast-data";
import { UNAVAILABLE_SOURCE } from "@/lib/forecast-selection";
import { isStale } from "@/lib/freshness";
import { reportReadError } from "@/lib/report-read-error";
import { isAllClear } from "@/lib/sector-outlook";
import { bothUnits } from "@/lib/units";

/** "2026-11-10 07:00" in Grenada time, the shape products store issuedAt in. */
const GRENADA_WALL_CLOCK = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Grenada",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Placeholder for a value the source did not supply. */
export const NOT_SUPPLIED = "Not supplied";

const WIND_SPEED_TILE = /^wind speed|^wind$/iu;
const WIND_DIRECTION_TILE = /^wind direction/iu;
const CHANCE_OF_RAIN_TILE = /^chance of rain/iu;

/** A whole-degree forecast temperature in the visitor's unit system. */
function degrees(value: number | null): ReactNode {
  if (value == null) return NOT_SUPPLIED;
  return (
    <Measure measure={{ low: value, places: 0, quantity: "temperature" }} />
  );
}

/** A figure in the visitor's unit system when it has numbers; otherwise its text. */
function figureOf(tile: Condition): ReactNode {
  if (tile.measure && bothUnits(tile.measure)) {
    return <Measure measure={tile.measure} />;
  }
  return tile.value;
}

function tileOf(day: ForecastDayData, pattern: RegExp) {
  return day.conditions.find((item) => pattern.test(item.label));
}

/** Direction and speed as one wind figure, e.g. "ENE 16 mph" in imperial. */
function windOf(day: ForecastDayData): ReactNode {
  const speed = tileOf(day, WIND_SPEED_TILE);
  const direction = tileOf(day, WIND_DIRECTION_TILE)?.value;
  if (speed?.measure && bothUnits(speed.measure)) {
    return (
      <Measure
        measure={{
          ...speed.measure,
          prefix: direction ? `${direction} ` : undefined,
        }}
      />
    );
  }
  return [direction, speed?.value].filter(Boolean).join(" ") || NOT_SUPPLIED;
}

/** "Today", "Tomorrow", else the weekday and date: also for yesterday. */
function dayLabel(date: string, now: Date) {
  return (
    relativeDay(date, now) ??
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(new Date(`${date}T12:00:00Z`))
  );
}

/** True when the day has an issued forecast behind it. */
function isIssued(day: ForecastDayData) {
  return (
    day.source !== "Awaiting publication" && day.source !== UNAVAILABLE_SOURCE
  );
}

/** How many days the forecast table shows: tonight plus four, as the evening forecast. */
export const FORECAST_TABLE_DAYS = 5;

/**
 * Rows for the forecast table from the first `count` backend-selected periods.
 * Days with no published forecast say so rather than showing blanks.
 */
export function forecastRows(
  days: readonly ForecastDayData[],
  count: number = FORECAST_TABLE_DAYS,
  now: Date = new Date()
): ReactNode[][] {
  return days.slice(0, count).map((day) => {
    const label = dayLabel(day.date, now);
    if (!isIssued(day))
      return [label, "No published forecast yet", "—", "—", "—", "—"];
    return [
      label,
      day.summary,
      degrees(day.high),
      degrees(day.low),
      windOf(day),
      tileOf(day, CHANCE_OF_RAIN_TILE)?.value ?? NOT_SUPPLIED,
    ];
  });
}

/** Whether any of the first `count` periods carries an issued forecast. */
export function hasIssuedForecast(
  days: readonly ForecastDayData[],
  count: number = FORECAST_TABLE_DAYS
) {
  return days.slice(0, count).some(isIssued);
}

export interface StationTile {
  detail?: ReactNode;
  label: string;
  /** Text, or a `Measure` that follows the unit switch. */
  value: ReactNode;
}

export interface StationReading {
  /** "Reported 16:00 AST", or "Last observed 11:00 AST" when stale. */
  observedAt: string;
  /** The reading's own time (ISO), for the provenance line. */
  observedAtIso: string;
  provisional: boolean;
  rows: ReactNode[][];
  stationName: string;
  tiles: StationTile[];
}

/** Rain in the table: its amount, then the period in brackets when given. */
function rainCell(tile: Condition | undefined): ReactNode {
  if (!tile) return "—";
  if (!tile.detail) return figureOf(tile);
  return (
    <>
      {figureOf(tile)} ({tile.detail})
    </>
  );
}

/** "Rising 0.8 hPa in 3 h": the trend word and the size of its change. */
function pressureNote(
  trend: string | undefined,
  changeHpa: number | null
): ReactNode {
  if (!trend) return undefined;
  if (changeHpa === null) return trend;
  return (
    <>
      {trend} <Measure measure={{ low: changeHpa, quantity: "pressure" }} /> in
      3 h
    </>
  );
}

export const MBIA_NAME = "Maurice Bishop International Airport (MBIA)";

/** Public figures for the single register station; null when no reading. */
export function stationReading(
  observation: PublicObservation | null | undefined,
  now: Date = new Date()
): StationReading | null {
  if (!observation) return null;
  const c = currentConditions(observation);
  const find = (label: string) => c.primary.find((t) => t.label === label);
  const wind = find("Wind");
  const pressure = find("Pressure");
  const rain = c.extra.find((t) => t.label === "Rain, 24 h") ?? find("Rain");
  const humidity = c.humidity == null ? null : `${c.humidity}%`;
  const temperature =
    c.temperature == null ? null : (
      <Measure measure={{ low: c.temperature, quantity: "temperature" }} />
    );
  const dewPoint =
    c.dewPoint == null ? undefined : (
      <>
        Dew point{" "}
        <Measure measure={{ low: c.dewPoint, quantity: "temperature" }} />
      </>
    );
  const pressureDetail = pressureNote(pressure?.detail, c.pressureChangeHpa);
  const stationName = observation.station_name || MBIA_NAME;
  const tiles: StationTile[] = [];
  if (temperature)
    tiles.push({ label: "Temperature", value: temperature, detail: dewPoint });
  if (wind) tiles.push({ label: "Wind", value: figureOf(wind) });
  if (humidity) tiles.push({ label: "Humidity", value: humidity });
  if (pressure)
    tiles.push({
      label: "Pressure",
      value: figureOf(pressure),
      detail: pressureDetail,
    });
  if (rain)
    tiles.push({
      label: rain.label,
      value: figureOf(rain),
      detail: rain.detail,
    });
  return {
    observedAtIso: c.observedAt,
    observedAt: `${isStale(c.observedAt, now) ? "Last observed" : "Reported"} ${localTime(c.observedAt)} AST`,
    provisional: c.provisional,
    stationName,
    tiles,
    rows: [
      [
        stationName,
        `${localTime(c.observedAt)} AST`,
        temperature ?? "—",
        humidity ?? "—",
        wind ? figureOf(wind) : "—",
        pressure ? figureOf(pressure) : "—",
        rainCell(rain),
      ],
    ],
  };
}

export interface Synopsis {
  id: string;
  issuedAt: string;
  kindLabel: string;
  paragraphs: string[];
  publishedAt: string;
  watch: string[];
}

const FORECAST_KINDS = new Set(["morning", "midday", "evening"]);
const KIND_LABELS: Record<string, string> = {
  morning: "Morning Forecast",
  midday: "Midday Forecast",
  evening: "Evening Forecast",
};
/** Typed watch text on forecasts issued before alerts were imported. */
const LEGACY_WATCH_KEYS = [
  "weatherAlert",
  "windAlert",
  "marineAlert",
  "weatherImpact",
  "windImpact",
  "marineImpact",
  "heatImpact",
  "dustImpact",
  "response",
] as const;

const ALERTS_UNCONFIRMED =
  "Weather alerts could not be fully confirmed when this forecast was issued.";

const PARAGRAPH_BREAK = /\r?\n\s*\r?\n/u;

/**
 * GMS alerts and CAP warnings in force when the forecast was issued (the
 * `advisories` snapshot FastAPI copies into each forecast). Forecasters no
 * longer type impacts; alerts and CAP are the source. `null` when the
 * forecast predates the snapshot or it cannot be read. `levels` adds the colour
 * in words, for a page that shows these lines without the alerts beside them.
 */
export function importedWatch(
  raw: string | undefined,
  { levels = false } = {}
): string[] | null {
  if (!raw?.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    reportReadError(error, "weather-synopsis");
    return null;
  }
  const items =
    parsed && typeof parsed === "object" && "items" in parsed
      ? (parsed as { items: unknown }).items
      : null;
  if (!Array.isArray(items)) return null;
  const complete =
    !!parsed &&
    typeof parsed === "object" &&
    (parsed as { complete?: unknown }).complete !== false;
  const entries = items.flatMap((item) => watchEntry(item, levels));
  // An All clear is information, not an alert in force (owner decision, 30 Oct
  // 2026): it follows the alerts as "All clear: <title>", as on the alerts page.
  const listed = [
    ...entries.filter((entry) => !entry.allClear),
    ...entries.filter((entry) => entry.allClear),
  ].map((entry) => entry.line);
  // A source or an item that could not be read is not "nothing in force": say so.
  return complete && entries.length >= items.length
    ? listed
    : [...listed, ALERTS_UNCONFIRMED];
}

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

/**
 * What was in force when this forecast was issued, for the forecast's own page: the
 * snapshot with its levels, else the words that an older issue had typed. When neither
 * can be read it says so: an empty list would read as "nothing was in force".
 */
export function watchWhenIssued(values: Record<string, string>): string[] {
  const lines = importedWatch(values.advisories, { levels: true });
  if (lines) return [...new Set(lines)];
  const typed = typedWatch(values);
  return typed.length > 0 ? typed : [ALERTS_UNCONFIRMED];
}

function typedWatch(values: Record<string, string>): string[] {
  const lines = LEGACY_WATCH_KEYS.map((key) => values[key]?.trim());
  return [...new Set(lines.filter((line): line is string => Boolean(line)))];
}

const LEVELS = new Set(["green", "yellow", "orange", "red"]);

/** One snapshot item as a "What to watch" line, or nothing when it has no words. */
function watchEntry(
  item: unknown,
  levels: boolean
): { allClear: boolean; line: string }[] {
  if (!item || typeof item !== "object") return [];
  const { colour, impacts, noticeType, title } = item as Record<
    string,
    unknown
  >;
  const name = text(title);
  const detail = text(impacts);
  if (
    name &&
    isAllClear({ colour: text(colour), notice_type: text(noticeType) })
  ) {
    return [{ allClear: true, line: `All clear: ${name}` }];
  }
  if (!name) return detail ? [{ allClear: false, line: detail }] : [];
  const level = text(colour).toLowerCase();
  const heading =
    levels && LEVELS.has(level) ? `${name} (${level} level)` : name;
  return [
    { allClear: false, line: detail ? `${heading}: ${detail}` : heading },
  ];
}

function paragraphsOf(text: string | undefined) {
  return (text ?? "")
    .split(PARAGRAPH_BREAK)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * The newest issued forecast's narrative. Its weather summary is the
 * forecaster's plain-language description; alerts, impacts and the overall
 * response fill "What to watch". GMS has no separate synopsis product kind.
 */
export function latestSynopsis(
  products: readonly PublicPublishedProduct[]
): Synopsis | null {
  const latest = [...products]
    .filter((p) => FORECAST_KINDS.has(p.kind) && p.values.summary?.trim())
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
  if (!latest) return null;
  const v = latest.values;
  const watch = importedWatch(v.advisories) ?? typedWatch(v);
  return {
    id: latest.id,
    // Products store issuedAt as Grenada wall-clock; publishedAt is UTC, so
    // convert it before it is shown as AST (legacy issues only).
    issuedAt:
      v.issuedAt ?? GRENADA_WALL_CLOCK.format(new Date(latest.publishedAt)),
    kindLabel: KIND_LABELS[latest.kind] ?? "Forecast",
    paragraphs: paragraphsOf(v.summary),
    publishedAt: latest.publishedAt,
    watch: [...new Set(watch)],
  };
}
