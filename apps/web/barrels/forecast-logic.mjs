// Pure rules behind the barrels.gd GMS forecast card (#2552). No DOM and no
// globals, so node:test checks them directly; forecast.mjs uses them in the
// browser. GMS owns the data (ADR-0033): values are shown as published,
// never edited, and always attributed with a link to the GMS site.

const GMS_NAME = "Grenada Meteorological Service";
export const ATTRIBUTION = `Forecast by the ${GMS_NAME}`;
export const GMS_SITE_URL = "https://weather.barrels.gd";
export const UNAVAILABLE_TEXT =
  "The Grenada Meteorological Service forecast is not available right now. See the official forecast and warnings on the GMS site.";
export const CHECK_ALERT_HUB = "See the Alert hub for current warnings.";
export const NO_ALERTS_TEXT = "No active warnings from GMS.";
const NO_AREA_TEXT = "none named";
const UNNAMED_AREA_TEXT = "and an area without a name";
export const DANGER_PASSED_TEXT = "The danger has passed for these areas";
// A failed warning check is never the line for a quiet day.
export const ALERTS_UNKNOWN_TEXT = "Weather warnings could not be checked.";
export const OTHER_PARTS_TEXT =
  "This warning has other parts, which may cover other areas. See the Alert hub.";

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

export const formatSiteTime = (time) =>
  Number.isFinite(time) ? `${grenadaTime.format(time)} Grenada time` : "";

function capTime(value) {
  const match = typeof value === "string" && CAP_TIME.exec(value);
  if (!match) return Number.NaN;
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
    return Number.NaN;
  return time;
}

const isAllClear = (part) =>
  Array.isArray(part?.response_types) &&
  part.response_types.includes("AllClear");
const languageOf = (part) =>
  typeof part.language === "string"
    ? part.language.slice(0, 2).toLowerCase()
    : "en";

function titleLanguage(language) {
  if (typeof language !== "string") return "";
  try {
    const [tag] = Intl.getCanonicalLocales(language);
    return tag.split("-")[0] === "en" ? "" : tag;
  } catch {
    return "";
  }
}

const sequenceOf = (part) =>
  Number.isFinite(part.sequence) ? part.sequence : 0;
const allClear = {
  colour: "green",
  level: "All clear",
  rank: warningLevels.size,
};
const levelOf = (part) =>
  isAllClear(part) ? allClear : warningLevel(part?.severity);

const byStrength = (a, b) => levelOf(a).rank - levelOf(b).rank;
const strongestFirst = (a, b) =>
  byStrength(a, b) ||
  Number(languageOf(a) !== "en") - Number(languageOf(b) !== "en") ||
  sequenceOf(a) - sequenceOf(b);
const effectiveTime = (part) =>
  part.effective ? capTime(part.effective) : Number.NEGATIVE_INFINITY;

function areaNames(part) {
  const areas = Array.isArray(part.areas) ? part.areas : [];
  // An unnamed area counts: a block that has one is not the same warning.
  return [
    ...new Set(areas.map((area) => text(area?.area_desc).toLowerCase())),
  ].sort();
}

function translates(part, shown) {
  return (
    languageOf(part) !== languageOf(shown) &&
    part.severity === shown.severity &&
    isAllClear(part) === isAllClear(shown) &&
    (part.effective ?? null) === (shown.effective ?? null) &&
    (part.expires ?? null) === (shown.expires ?? null) &&
    JSON.stringify(areaNames(part)) === JSON.stringify(areaNames(shown))
  );
}

function distinctParts(parts) {
  const shown = [];
  for (const part of parts)
    if (!shown.some((visible) => translates(part, visible))) shown.push(part);
  return shown;
}

function partsToShow(parts, now) {
  if (!Number.isFinite(now)) {
    return {
      shown: distinctParts([...parts].sort(strongestFirst)),
      active: [],
    };
  }

  const left = parts
    .filter((part) => {
      const end = capTime(part.expires);
      return !(end <= now || end <= effectiveTime(part));
    })
    .sort(strongestFirst);
  const active = left.filter((part) => effectiveTime(part) <= now);
  const future = left.filter((part) => effectiveTime(part) > now);
  const warning = active.find((part) => !isAllClear(part));
  const clear = active.find(isAllClear);
  const futureWarnings = future.filter((part) => !isAllClear(part));
  const coming = futureWarnings.sort(
    (a, b) => effectiveTime(a) - effectiveTime(b) || strongestFirst(a, b)
  )[0];
  // A later All Clear cannot clear a warning that is still active or upcoming.
  const showFutureClear = active.length === 0 && !coming;
  const futureClear = showFutureClear
    ? future.sort(
        (a, b) => effectiveTime(a) - effectiveTime(b) || strongestFirst(a, b)
      )[0]
    : undefined;
  const shown = [warning, coming, clear, futureClear].filter(Boolean);
  // An unreadable start cannot establish whether a readable part is in force.
  if (shown.length === 0 && left.length > 0) shown.push(left[0]);
  const other = left.filter(
    (part) =>
      (showFutureClear || !isAllClear(part) || !future.includes(part)) &&
      !shown.some((visible) => part === visible || translates(part, visible))
  );
  let otherParts = other.length > 0 ? OTHER_PARTS_TEXT : "";
  const activeRank = levelOf(warning ?? shown[0]).rank;
  const strongestShownRank = Math.min(
    activeRank,
    levelOf(coming ?? shown[0]).rank
  );
  if (
    other.some(
      (part) =>
        effectiveTime(part) > now && levelOf(part).rank < strongestShownRank
    )
  )
    otherParts =
      "A more serious part follows later and may cover other areas. See the Alert hub.";
  else if (
    other.some(
      (part) =>
        Number.isNaN(effectiveTime(part)) && levelOf(part).rank < activeRank
    )
  )
    otherParts =
      "This warning has a more serious part, which may cover other areas. See the Alert hub.";
  return { shown, active, otherParts };
}

// The feed's own words. A block with no readable area must say so, because
// silence reads as the whole country.
function areaText(part) {
  const areas = Array.isArray(part?.areas) ? part.areas : [];
  const names = areas.map((area) => text(area?.area_desc));
  const named = [...new Set(names.filter(Boolean))];
  if (named.length === 0) return NO_AREA_TEXT;
  if (named.length < new Set(names).size) named.push(UNNAMED_AREA_TEXT);
  return named.join(", ");
}

const isWarning = ({ colour }) => colour !== "green" && colour !== "grey";

export function warningDisplay(alerts) {
  const parts = alerts.flatMap((alert) => alert.parts);
  if (parts.length === 0) return { heading: "", line: NO_ALERTS_TEXT };
  const warning = parts.some(isWarning);
  const clear = parts.some((part) => part.allClear);
  const other = parts.some(
    (part) =>
      !part.allClear && (part.colour === "green" || part.colour === "grey")
  );
  const subject = warning ? "Weather warnings" : "Weather alerts";
  const title = warning && other ? `${subject} and alerts` : subject;
  let heading = title;
  if (clear) heading = `${title} and updates`;
  else if (parts.every(({ inEffect }) => inEffect))
    heading = `${title} in force`;
  let line = "See the alerts above.";
  if (warning) line = "See the warnings above.";
  else if (clear && !other) line = "See the update above.";
  return { heading, line };
}

function describePart(info, sent, now, inEffect, showClearance) {
  // The warning takes effect at effective. The hazard itself can start later.
  const times = [capTime(info?.effective), capTime(info?.onset)].filter(
    Number.isFinite
  );
  const start = times.length > 0 ? Math.max(...times) : Number.NaN;
  let startLabel = "Start";
  if (Number.isFinite(now)) startLabel = start > now ? "Starts" : "Started";
  const allClear = isAllClear(info);
  const areas = areaText(info);
  const guidance = allClear && showClearance ? `${DANGER_PASSED_TEXT}.` : "";
  return {
    ...levelOf(info),
    allClear,
    areas,
    guidance,
    headline: text(info?.headline) || text(info?.event) || UNNAMED_ALERT_TEXT,
    language: titleLanguage(info?.language),
    issuer: text(info?.sender_name) || GMS_NAME,
    // CAP sent is shared by all blocks. Start and expiry come from the block.
    issued: formatSiteTime(capTime(sent)),
    validUntil: formatSiteTime(capTime(info?.expires)),
    starts: formatSiteTime(start),
    startLabel: Number.isFinite(start) ? startLabel : "",
    inEffect,
  };
}

const isBlock = (part) =>
  part && typeof part === "object" && !Array.isArray(part);
const alertBlocks = (item) =>
  (Array.isArray(item.info) ? item.info : []).filter(isBlock);

function contradictsClock(item, now) {
  if (item?.status !== "Actual" || item.msg_type === "Cancel") return false;
  if (capTime(item.sent) > now + 60_000) return true;
  const blocks = alertBlocks(item);
  return (
    blocks.length > 0 &&
    blocks.every((part) => capTime(part.expires) < now - 60_000)
  );
}

const feedContradictsClock = (items, now) =>
  Number.isFinite(now) && items.some((item) => contradictsClock(item, now));

function readAlert(item, now, moments, showClearance) {
  const blocks = alertBlocks(item);
  for (const part of blocks) {
    for (const value of [part.effective, part.onset, part.expires]) {
      const moment = capTime(value);
      if (Number.isFinite(moment)) moments.add(moment);
    }
  }
  const { shown, active, otherParts } = partsToShow(blocks, now);
  if (blocks.length > 0 && shown.length === 0) return null;
  const parts = (shown.length > 0 ? shown : [undefined]).map((part) =>
    describePart(part, item.sent, now, active.includes(part), showClearance)
  );
  return {
    identifier: text(item.identifier),
    parts,
    rank: Math.min(...parts.map(({ rank }) => rank)),
    otherParts: otherParts ?? "",
  };
}

const outOfScope = (item) =>
  item?.msg_type === "Cancel" || OTHER_STATUSES.has(item?.status);

const optionalTime = (value) =>
  value == null || value === "" ? Number.NEGATIVE_INFINITY : capTime(value);

function clearanceBlock(part, now) {
  if (!isBlock(part)) return "unknown";
  const start = optionalTime(part.effective);
  const end = capTime(part.expires);
  if (!(start < end)) return "unknown";
  if (end <= now) return "ended";
  if (
    start <= now &&
    optionalTime(part.onset) <= now &&
    isAllClear(part) &&
    part.response_types.every((type) => type === "AllClear") &&
    (text(part.headline) || text(part.event)) &&
    Array.isArray(part.areas) &&
    part.areas.length > 0 &&
    part.areas.every((area) => text(area?.area_desc))
  )
    return "current";
  return "unknown";
}

// Require a trusted clock and a complete list. Skip cancels, excluded statuses
// and blocks with a readable time range that has ended. Read the raw blocks
// of every Actual Alert or Update before choosing what to show. At least one
// block must remain. All must be in force with only AllClear, a title and
// named areas.
function allowsClearance(items, now, incomplete) {
  if (!Number.isFinite(now) || incomplete) return false;
  let current = false;
  for (const item of items) {
    if (outOfScope(item)) continue;
    if (
      item?.status !== "Actual" ||
      (item.msg_type !== "Alert" && item.msg_type !== "Update")
    )
      return false;
    if (!Array.isArray(item.info) || item.info.length === 0) return false;
    for (const part of item.info) {
      const state = clearanceBlock(part, now);
      if (state === "unknown") return false;
      if (state === "current") current = true;
    }
  }
  return current;
}

// Use readable entries from a partial list, but only a fully read list can
// confirm there are no active warnings.
export function parseAlerts(body, now = Number.NaN) {
  if (!(body && Array.isArray(body.data))) return null;
  // CapAlertListPublicView requires count. Compare the raw list before filters.
  const countMismatch = body.count !== body.data.length;
  if (
    body.data.length === 0 &&
    typeof body.count === "number" &&
    body.count > 0
  )
    return null;
  const clockUnknown = feedContradictsClock(body.data, now);
  const displayTime = clockUnknown ? Number.NaN : now;
  const scoped = body.data.filter((item) => !outOfScope(item));
  const actual = scoped.filter((item) => item?.status === "Actual");
  const unreadableEntry = actual.length !== scoped.length;
  const incomplete =
    countMismatch ||
    unreadableEntry ||
    actual.some((item) => !MESSAGE_TYPES.has(item.msg_type));
  const showClearance = allowsClearance(body.data, displayTime, incomplete);
  const alerts = [];
  const ended = [];
  const moments = new Set();
  for (const item of actual) {
    const alert = readAlert(item, displayTime, moments, showClearance);
    if (alert) alerts.push(alert);
    else if (text(item.identifier)) ended.push(text(item.identifier));
  }
  if (unreadableEntry && alerts.length === 0 && !countMismatch) return null;
  return {
    alerts: alerts.sort((a, b) => a.rank - b.rank),
    incomplete,
    moments: [...moments],
    ended,
    ...(clockUnknown && { clockUnknown }),
  };
}
