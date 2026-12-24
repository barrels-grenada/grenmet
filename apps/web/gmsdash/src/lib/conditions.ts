import type { GmsProMetar } from "@barrelsgd/api-client";
import { compass } from "@/lib/chart";

const MINUTE_MS = 60_000;
/** A METAR is routine hourly; older than this it is no longer "current". */
export const METAR_STALE_MINUTES = 90;

const CATEGORY_TEXT = {
  IFR: "Instrument conditions",
  LIFR: "Low instrument conditions",
  MVFR: "Marginal visual conditions",
  VFR: "Visual conditions",
} as const;

/** With an unknown ceiling IFR is the best it can be, and the text says so. */
export function categoryText(
  category: GmsProMetar["flight_category"],
  ceilingUnknown = false
): string | undefined {
  if (!category) return undefined;
  const text = CATEGORY_TEXT[category];
  return ceilingUnknown && category === "IFR" ? `${text} or worse` : text;
}

/** IFR and LIFR need attention; the text always says which. */
export function needsAttention(category: GmsProMetar["flight_category"]) {
  return category === "IFR" || category === "LIFR";
}

export function windText(wind: GmsProMetar["wind"]): string {
  if (!wind) return "No value";
  if (wind.speed_kt === 0) return "Calm";
  let from = "";
  if (wind.variable) from = "Variable";
  else if (wind.direction_deg != null) from = compass(wind.direction_deg);
  return `${from} ${wind.speed_kt} kt`.trim();
}

export function gustText(wind: GmsProMetar["wind"]): string | undefined {
  return wind?.gust_kt == null ? undefined : `Gusts ${wind.gust_kt} kt`;
}

/** Visibility as METAR reports it: 9999 m is "10 km or more". */
export function visibilityText(metres: number | null | undefined): string {
  if (metres == null) return "No value";
  if (metres >= 9999) return "10 km or more";
  if (metres >= 1000) return `${Math.round(metres / 100) / 10} km`;
  return `${metres} m`;
}

/** A ceiling the report does not give is never written as "No ceiling". */
export function ceilingText(
  metar: Pick<GmsProMetar, "ceiling_ft" | "ceiling_unknown">
): string {
  const feet = metar.ceiling_ft;
  if (feet == null) return metar.ceiling_unknown ? "Not known" : "No ceiling";
  const height = `${feet.toLocaleString("en-GB")} ft`;
  return metar.ceiling_unknown ? `${height} or lower` : height;
}

/** Minutes since the observation, never negative. */
export function ageMinutes(observedAt: string, now: number): number | null {
  const time = Date.parse(observedAt);
  return Number.isNaN(time)
    ? null
    : Math.max(0, Math.round((now - time) / MINUTE_MS));
}

export function ageText(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min ago`;
}

const readTimeFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "numeric",
  hourCycle: "h12",
  minute: "2-digit",
  timeZone: "America/Grenada",
});
const readDayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "America/Grenada",
  weekday: "short",
});

/** Grenada time a page was read, "9:05 am", with the day once it is not today. */
export function formatReadAt(readAt: number, now: number): string {
  const time = readTimeFormat.format(readAt);
  const day = readDayFormat.format(readAt);
  return day === readDayFormat.format(now) ? time : `${time} on ${day}`;
}
