// Pure rules behind the barrels.gd GMS forecast card (#2552). No DOM and no
// globals, so node:test checks them directly; forecast.mjs uses them in the
// browser. GMS owns the data (ADR-0033): values are shown as published,
// never edited, and always attributed with a link to the GMS site.

export const ATTRIBUTION = "Forecast by the Grenada Meteorological Service";
export const GMS_SITE_URL = "https://weather.barrels.gd";
export const UNAVAILABLE_TEXT =
  "The Grenada Meteorological Service forecast is not available right now. See the official forecast and warnings on the GMS site.";
export const NO_ALERTS_TEXT = "No active warnings from GMS.";
// A failed warning check is never the line for a quiet day.
export const ALERTS_UNKNOWN_TEXT = "Weather warnings could not be checked.";

// For an alert in force that came without a title.
export const UNNAMED_ALERT_TEXT =
  "An alert without a title. Open the Alert hub to read it.";

export function forecastRoute(apiOrigin) {
  return `${apiOrigin}/api/v1/wxproducts/public/forecast`;
}

export function alertsRoute(apiOrigin) {
  return `${apiOrigin}/api/cap/latest-active`;
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
// The tile build_tiles (product_presentation.py) gives the weather text.
const WEATHER_TILE = "Weather type";
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;

function weekdayOf(date) {
  const match = DATE_ONLY.exec(date);
  if (!match) return "";
  const day = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
  return WEEKDAYS[day.getUTCDay()];
}

const numberOrNull = (value) => (typeof value === "number" ? value : null);

// The public forecast as a list of days, or null when the body is not one.
export function parseForecast(body) {
  if (!(body && Array.isArray(body.periods)) || body.periods.length === 0)
    return null;
  const days = [];
  for (const period of body.periods) {
    if (!(period && typeof period.date === "string")) return null;
    const weather = Array.isArray(period.conditions)
      ? period.conditions.find((tile) => tile?.label === WEATHER_TILE)
      : null;
    const summary = weather?.value ?? period.details?.summary ?? "";
    days.push({
      date: period.date,
      weekday: weekdayOf(period.date),
      summary: typeof summary === "string" ? summary : "",
      high: numberOrNull(period.high),
      low: numberOrNull(period.low),
    });
  }
  // Nothing published yet: five rows of dashes help nobody.
  if (
    days.every((day) => !day.summary && day.high === null && day.low === null)
  )
    return null;
  return { days };
}

// Same CAP order and public words as packages/gms/src/warning-levels.ts.
const warningLevels = new Map(
  [
    ["Extreme", "red", "Red · Take action now"],
    ["Severe", "amber", "Orange · Be prepared"],
    ["Moderate", "yellow", "Yellow · Be aware"],
    ["Minor", "green", "Green alert"],
    ["Unknown", "grey", "Severity not stated"],
  ].map(([severity, colour, level], rank) => [
    severity,
    { colour, level, rank },
  ])
);
const warningLevel = (severity) =>
  warningLevels.get(severity) ?? warningLevels.get("Unknown");

const OTHER_STATUSES = new Set(["Exercise", "System", "Test", "Draft"]);
const MESSAGE_TYPES = new Set(["Alert", "Update", "Ack", "Error"]);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const CAP_TIME =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const grenadaTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatTime(value) {
  const match = typeof value === "string" && CAP_TIME.exec(value);
  if (!match) return "";
  const day = new Date(match[1]);
  const time = Date.parse(value);
  // Date.parse rolls some impossible dates over into the next month.
  if (
    !(
      Number.isFinite(time) &&
      Number.isFinite(day.getTime()) &&
      day.toISOString().startsWith(match[1])
    )
  )
    return "";
  return `${grenadaTime.format(time)} Grenada time`;
}

const readTime = (value) =>
  typeof value === "string" ? Date.parse(value) : Number.NaN;
const isAllClear = (part) =>
  Array.isArray(part?.response_types) &&
  part.response_types.includes("AllClear");
const languageOf = (part) =>
  typeof part.language === "string"
    ? part.language.slice(0, 2).toLowerCase()
    : "en";
const sequenceOf = (part) =>
  Number.isFinite(part.sequence) ? part.sequence : 0;
const allClear = {
  colour: "green",
  level: "All clear",
  rank: warningLevels.size,
};

// Match partToTell in packages/gms/src/warning-parts.ts. A missing server
// clock leaves every part eligible, even when the visitor's clock is wrong.
function partToTell(blocks, now) {
  const all = (Array.isArray(blocks) ? blocks : []).filter(
    (block) => block && typeof block === "object" && !Array.isArray(block)
  );
  const left = all.filter((part) => !(readTime(part.expires) <= now));
  return (left.length > 0 ? left : all).sort(
    (a, b) =>
      Number(isAllClear(a)) - Number(isAllClear(b)) ||
      Number(languageOf(a) !== "en") - Number(languageOf(b) !== "en") ||
      warningLevel(a.severity).rank - warningLevel(b.severity).rank ||
      sequenceOf(a) - sequenceOf(b)
  )[0];
}

// Use readable entries from a partial list, but only a fully read list can
// confirm there are no active warnings.
export function parseAlerts(body, now = Number.NaN) {
  if (!(body && Array.isArray(body.data))) return null;
  const alerts = [];
  let incomplete = false;
  for (const item of body.data) {
    if (item?.msg_type === "Cancel" || OTHER_STATUSES.has(item?.status))
      continue;
    if (item?.status !== "Actual") {
      incomplete = true;
      continue;
    }
    if (!MESSAGE_TYPES.has(item.msg_type)) incomplete = true;
    const info = partToTell(item.info, now);
    const start = Number.isFinite(readTime(info?.onset))
      ? info.onset
      : info?.effective;
    alerts.push({
      ...(isAllClear(info) ? allClear : warningLevel(info?.severity)),
      identifier: text(item.identifier),
      headline: text(info?.headline) || text(info?.event) || UNNAMED_ALERT_TEXT,
      // CAP sent is shared by all blocks. Only expiry comes from the block.
      issued: formatTime(item.sent),
      validUntil: formatTime(info?.expires),
      starts: readTime(start) > now ? formatTime(start) : "",
    });
  }
  if (incomplete && alerts.length === 0) return null;
  return { alerts: alerts.sort((a, b) => a.rank - b.rank), incomplete };
}
