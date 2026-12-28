// Pure rules behind the barrels.gd GMS forecast card (#2552). No DOM and no
// globals, so node:test checks them directly; forecast.mjs uses them in the
// browser. GMS owns the data (ADR-0033): values are shown as published,
// never edited, and always attributed with a link to the GMS site.

export const ATTRIBUTION = "Forecast by the Grenada Meteorological Service";
export const GMS_SITE_URL = "https://weather.barrels.gd";
export const UNAVAILABLE_TEXT =
  "The Grenada Meteorological Service forecast is not available right now. See the official forecast and warnings on the GMS site.";
export const NO_ALERTS_TEXT = "No active warnings from GMS.";
export const ALERTS_UNKNOWN_TEXT =
  "Weather warnings could not be checked. Open the GMS site to see them.";

// For a warning in force that came without a title.
export const UNNAMED_ALERT_TEXT =
  "A warning without a title. Open the Alert hub to read it.";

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

// Active public warnings: real (Actual) alerts that are not cancellations.
// Null when the body is not an alert list, so the caller can tell "no
// warnings" from "could not read warnings".
export function parseAlerts(body) {
  if (!(body && Array.isArray(body.data))) return null;
  const alerts = [];
  for (const item of body.data) {
    if (item?.status !== "Actual" || item.msg_type === "Cancel") continue;
    const info = Array.isArray(item.info) ? item.info[0] : null;
    // Never dropped: a missing title must not read as "no warnings".
    const headline = info?.headline || info?.event || UNNAMED_ALERT_TEXT;
    alerts.push({ headline, severity: info?.severity ?? "" });
  }
  return alerts;
}

// The line on the Weather tile. Null means the warnings could not be read, and
// that must never look like calm weather. Warnings in force have their own card.
export function alertsLine(alerts) {
  if (alerts === null) return ALERTS_UNKNOWN_TEXT;
  return alerts.length === 0 ? NO_ALERTS_TEXT : "";
}
