// GMS forecast and warnings on the barrels.gd home page (#2552).
// The Weather tile leads visitors to the official source while the check is
// pending or scripts are off. The card opens for alerts or a failed check.

import { API_ORIGIN as BUILD_API_ORIGIN } from "./api-config.mjs";
import {
  ALERTS_UNKNOWN_TEXT,
  alertsRoute,
  CHECK_ALERT_HUB,
  DANGER_PASSED_TEXT,
  forecastRoute,
  formatSiteTime,
  NO_ALERTS_TEXT,
  parseAlerts,
  parseForecast,
  UNAVAILABLE_TEXT,
  warningDisplay,
} from "./forecast-logic.mjs";

const API_ORIGIN =
  location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? "http://localhost:8000"
    : BUILD_API_ORIGIN;

async function getJson(url) {
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

// The Weather tile shows the first published day. The high is drawn large, so
// the line says what the number is and which day it belongs to.
function renderDay(tile, day) {
  const high = tile.querySelector("[data-forecast-high]");
  setHidden(high, day.high === null);
  setText(high, day.high === null ? "" : `${Math.round(day.high)}°`);
  const name = day.weekday || day.date;
  const line = [day.high === null ? name : `High for ${name}`, day.summary]
    .filter(Boolean)
    .join(". ");
  setText(tile.querySelector("[data-forecast-line]"), line);
}

function renderForecast(tile, forecast) {
  if (forecast) {
    // Empty, not deleted: load() finds the tile by this attribute.
    if (tile.dataset.forecast !== "") tile.dataset.forecast = "";
    renderDay(tile, forecast.days[0]);
    return;
  }
  if (tile.dataset.forecast !== "unavailable")
    tile.dataset.forecast = "unavailable";
  setHidden(tile.querySelector("[data-forecast-high]"), true);
  setText(tile.querySelector("[data-forecast-line]"), UNAVAILABLE_TEXT);
}

function warningIcon() {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("aria-hidden", "true");
  const triangle = document.createElementNS(namespace, "path");
  triangle.setAttribute("d", "M8 1.5 15 14H1L8 1.5ZM8 6v3.5m0 2v.25");
  triangle.setAttribute("fill", "none");
  triangle.setAttribute("stroke", "currentColor");
  triangle.setAttribute("stroke-linejoin", "round");
  triangle.setAttribute("stroke-linecap", "round");
  icon.append(triangle);
  return icon;
}

function partDetails({
  issuer,
  issued,
  validUntil,
  starts,
  startLabel,
  areas,
}) {
  return [
    issuer,
    areas && `Areas: ${areas}`,
    issued && `Issued ${issued}`,
    starts && `${startLabel} ${starts}`,
    validUntil && `Valid until ${validUntil}`,
  ].filter(Boolean);
}

function spokenPart(part, current) {
  const details = [part.level, part.headline, ...partDetails(part)].join(". ");
  return current && part.guidance
    ? `${details}. ${part.guidance}`
    : `${details}.`;
}

function alertPart(part) {
  const { colour, level, headline, guidance, language } = part;
  const block = document.createElement("div");
  block.className = "warning-part";
  const chip = document.createElement("span");
  chip.className = "warning-level";
  chip.dataset.warningColour = colour;
  chip.append(warningIcon(), level);
  const title = document.createElement("strong");
  title.textContent = headline;
  if (language) title.setAttribute("lang", language);
  const details = document.createElement("small");
  details.textContent = partDetails(part).join(" · ");
  block.append(chip, title, details);
  if (guidance) {
    const explanation = document.createElement("p");
    explanation.className = "warning-guidance";
    explanation.textContent = guidance;
    block.append(explanation);
  }
  return block;
}

function alertItem({ parts, otherParts }) {
  const item = document.createElement("li");
  item.append(...parts.map(alertPart));
  if (otherParts) {
    const note = document.createElement("p");
    note.textContent = otherParts;
    item.append(note);
  }
  return item;
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function setHidden(element, hidden) {
  if (element.hidden !== hidden) element.hidden = hidden;
}

let shownAlerts = [];
let lastChecked = "";
let alertAnnouncement = "";

function mergeAlerts(previous, result) {
  if (!result) return previous;
  if (!result.incomplete) return result.alerts;
  // Keep previously seen alerts that the partial answer could not confirm.
  const missing = previous
    .filter(
      (old) =>
        !(
          result.ended.includes(old.identifier) ||
          result.alerts.some((fresh) =>
            old.identifier
              ? old.identifier === fresh.identifier
              : old.parts[0].headline === fresh.parts[0].headline
          )
        )
    )
    .map((old) => ({
      ...old,
      parts: old.parts.map((part) => ({ ...part, guidance: "" })),
    }));
  return [...result.alerts, ...missing].sort((a, b) => a.rank - b.rank);
}

function checkMessage(result, hasAlerts) {
  let message = "";
  if (!result) {
    message = hasAlerts
      ? "The newest check failed. These alerts may have changed. Check the Alert hub for the current warnings."
      : "This is not the same as no warnings. Check the Alert hub.";
  } else if (result.incomplete) {
    message =
      "The newest check was incomplete. Check the Alert hub for the current warnings.";
  }
  return message && lastChecked
    ? `${message} Last checked ${lastChecked}.`
    : message;
}

function updateCard({
  tile,
  card,
  title,
  note,
  list,
  quiet,
  heading,
  message,
  alerts,
}) {
  const focused = document.activeElement;
  const focusWasInCard = focused && card.contains(focused);
  if (JSON.stringify(shownAlerts) !== JSON.stringify(alerts))
    list.replaceChildren(...alerts.map(alertItem));
  shownAlerts = alerts;
  setHidden(list, alerts.length === 0);
  setHidden(note, !message);
  setText(note, message);
  if (!quiet) setText(title, heading);
  setHidden(card, quiet);
  if (focusWasInCard && (quiet || !card.contains(focused))) {
    const neighbour = quiet ? tile : card.querySelector("a");
    neighbour.focus();
  }
}

function renderAlerts(tile, card, status, result, now) {
  const alerts = mergeAlerts(shownAlerts, result);
  const complete = Boolean(result && !result.incomplete);
  const hasAlerts = alerts.length > 0;
  const quiet = complete && !hasAlerts;
  const title = card.querySelector("[data-forecast-alerts-title]");
  const note = card.querySelector("[data-forecast-alerts-note]");
  const list = card.querySelector("[data-forecast-alerts]");
  const display = warningDisplay(alerts);
  let { heading } = display;
  if (!complete) {
    heading = hasAlerts
      ? "Last reported weather alerts"
      : "We could not check for warnings";
  }
  const message = checkMessage(result, hasAlerts);
  updateCard({
    tile,
    card,
    title,
    note,
    list,
    quiet,
    heading,
    message,
    alerts,
  });
  if (complete && Number.isFinite(now)) lastChecked = formatSiteTime(now);
  card.toggleAttribute("data-warning-stale", !complete);
  setText(status, complete ? display.line : ALERTS_UNKNOWN_TEXT);
  calmUntil = quiet
    ? performance.now() + CHECK_EVERY_MS + CLOCK_MARGIN_MS
    : Number.POSITIVE_INFINITY;
  return quiet
    ? NO_ALERTS_TEXT
    : [
        `${heading}.`,
        message,
        ...alerts.flatMap(({ parts, otherParts }) => [
          ...parts.map((part) => spokenPart(part, complete)),
          otherParts,
        ]),
      ]
        .filter(Boolean)
        .join(" ");
}

async function readSiteTime() {
  // The API's Date header is not exposed across origins. Use the static
  // site's HTTP clock for selection and the time of the last good check.
  try {
    const response = await fetch("/", {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    return response.ok ? Date.parse(response.headers.get("Date")) : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

let goodForecastAt = Number.NEGATIVE_INFINITY;
const retry = document.querySelector("[data-forecast-retry]");
const announcement = document.querySelector(
  "[data-forecast-alerts-announcement]"
);
const forecastAnnouncement = document.querySelector(
  "[data-forecast-announcement]"
);
let forecastFailed = false;
let alertsFailed = false;
let forecastQuickRetryUsed = false;
let alertsQuickRetryUsed = false;

const hasFailure = () => forecastFailed || alertsFailed;

async function readWarnings(tile, card, canRender, press) {
  const status = tile.querySelector("[data-forecast-alerts-status]");
  const body = await getJson(alertsRoute(API_ORIGIN));
  if (!canRender()) return;
  const now = Array.isArray(body?.data) ? await readSiteTime() : Number.NaN;
  if (!canRender()) return;
  const result = parseAlerts(body, now);
  const siteTime = result?.clockUnknown ? Number.NaN : now;
  alertsFailed = !result || result.incomplete;
  recordMoments(result, siteTime);
  let message;
  try {
    message = renderAlerts(tile, card, status, result, siteTime);
  } catch {
    alertsFailed = true;
    message = renderAlerts(tile, card, status, null, Number.NaN);
  }
  if (press?.warnings) {
    announcement.replaceChildren(message);
    press.warnings = false;
  } else if (message !== alertAnnouncement) {
    setText(announcement, message);
  }
  alertAnnouncement = message;
}

async function load(canRender, press) {
  const tile = document.querySelector("[data-forecast]");
  const card = document.querySelector("[data-forecast-alerts-card]");
  if (!(tile && card)) return;
  const readForecast = performance.now() - goodForecastAt >= 30 * 60_000;
  if (press && readForecast) press.forecast = true;
  // A warning never waits for the forecast.
  await Promise.all([
    readForecast &&
      getJson(forecastRoute(API_ORIGIN)).then((body) => {
        if (!canRender()) return;
        const forecast = parseForecast(body);
        forecastFailed = !forecast;
        goodForecastAt = forecast
          ? performance.now()
          : Number.NEGATIVE_INFINITY;
        renderForecast(tile, forecast);
      }),
    readWarnings(tile, card, canRender, press),
  ]);
  if (!canRender()) return;
  if (
    (forecastFailed && !forecastQuickRetryUsed) ||
    (alertsFailed && !alertsQuickRetryUsed)
  )
    normalDue = Math.min(
      normalDue,
      performance.now() + WAKE_PROBE_MS + Math.random() * 5000
    );
  forecastQuickRetryUsed = forecastFailed;
  alertsQuickRetryUsed = alertsFailed;
  if (retry) {
    if (press && !hasFailure() && document.activeElement === retry)
      tile.focus();
    // A background recovery lets keyboard focus leave the button naturally.
    setHidden(retry, !hasFailure() && document.activeElement !== retry);
  }
  if (press?.forecast) {
    forecastAnnouncement?.replaceChildren(
      forecastFailed ? UNAVAILABLE_TEXT : "Forecast updated."
    );
    press.forecast = false;
  }
}

// Use the CAP hub's five-minute staleness threshold for this feed. The shorter
// wake probe detects suspended timers without polling the feed between checks.
const CHECK_EVERY_MS = 5 * 60_000;
const WAKE_PROBE_MS = 30_000;
const CLOCK_MARGIN_MS = 5000;
const MOMENT_GRACE_MS = 3000;
let suspended = true;
let timer;
let reading = false;
let queued = false;
let superseded = false;
let answeringPress = false;
let queuedPress;
let normalDue = Number.POSITIVE_INFINITY;
let calmUntil = Number.POSITIVE_INFINITY;
let lastTick;
const moments = new Map();
const checkedMoments = new Set();

const canCheck = () => !suspended && document.visibilityState === "visible";

function recordMoments(result, siteTime) {
  if (!(result && Number.isFinite(siteTime))) return;
  if (!result.incomplete) moments.clear();
  const received = performance.now();
  for (const moment of result.moments) {
    if (moment > siteTime && !checkedMoments.has(moment)) {
      moments.set(moment, received + moment - siteTime + MOMENT_GRACE_MS);
    }
  }
}

function takeDueMoments(now) {
  let due = false;
  for (const [moment, when] of moments) {
    if (when > now) continue;
    moments.delete(moment);
    checkedMoments.add(moment);
    due = true;
  }
  return due;
}

function showPending() {
  const tile = document.querySelector("[data-forecast]");
  const status = tile?.querySelector("[data-forecast-alerts-status]");
  if (status) setText(status, CHECK_ALERT_HUB);
  // Keep the last semantic result for deduplication. The visible tile carries
  // a renewed calm result without a live announcement on every check.
  const spoken = announcement?.textContent ?? "";
  if (spoken.includes(NO_ALERTS_TEXT) || spoken.includes(DANGER_PASSED_TEXT))
    announcement.replaceChildren();
  if (forecastAnnouncement?.textContent) forecastAnnouncement.replaceChildren();
  if (shownAlerts.length === 0) return;
  const card = document.querySelector("[data-forecast-alerts-card]");
  card.toggleAttribute("data-warning-stale", true);
  setText(
    card.querySelector("[data-forecast-alerts-title]"),
    "Last reported weather alerts"
  );
  const note = card.querySelector("[data-forecast-alerts-note]");
  if (lastChecked && note.hidden) {
    setText(note, `Last checked ${lastChecked}.`);
    setHidden(note, false);
  }
}

async function check() {
  const press = queuedPress;
  queued = false;
  superseded = false;
  queuedPress = undefined;
  answeringPress = Boolean(press);
  reading = true;
  retry?.setAttribute("aria-disabled", "true");
  try {
    // Finish an in-flight request without publishing its answer after another
    // check becomes due. A press never discards an answer on its way. One queued check is enough, even on a double resume.
    await load(() => {
      pulse();
      return canCheck() && !superseded;
    }, press);
  } finally {
    reading = false;
    answeringPress = false;
    if (queued && (press?.warnings || press?.forecast)) queuedPress ??= press;
    if (queued && canCheck()) void check();
    else retry?.removeAttribute("aria-disabled");
    schedule();
  }
}

function requestCheck(now, retrying = false) {
  normalDue = now + CHECK_EVERY_MS;
  calmUntil = Number.POSITIVE_INFINITY;
  showPending();
  queued = true;
  if (!retrying) superseded = true;
  if (retrying) queuedPress ??= { warnings: true, forecast: false };
  if (!reading) void check();
}

function schedule() {
  clearTimeout(timer);
  if (!canCheck()) return;
  const now = performance.now();
  // This cap also keeps delays inside setTimeout's signed 32-bit range.
  let due = Math.min(now + WAKE_PROBE_MS, normalDue, calmUntil);
  for (const moment of moments.values()) due = Math.min(due, moment);
  timer = setTimeout(() => pulse(due), Math.max(0, due - now));
}

function pulse(timerDue = Number.POSITIVE_INFINITY) {
  if (!canCheck()) return;
  const now = performance.now();
  const wall = Date.now();
  // Some platforms pause performance.now() in sleep. A wall-clock
  // discontinuity can trigger a check, but never tells us what time it is.
  const woke =
    lastTick &&
    (now - timerDue > CLOCK_MARGIN_MS ||
      now - lastTick.now > WAKE_PROBE_MS + CLOCK_MARGIN_MS ||
      Math.abs(wall - lastTick.wall - (now - lastTick.now)) > CLOCK_MARGIN_MS);
  lastTick = { now, wall };
  if (takeDueMoments(now) || woke || now >= normalDue || now >= calmUntil)
    requestCheck(now);
  schedule();
}

function suspendChecks() {
  suspended = true;
  clearTimeout(timer);
}

function resumeChecks() {
  // Either visibilitychange or pageshow can arrive first after a restore.
  if (!suspended || document.visibilityState !== "visible") return;
  suspended = false;
  normalDue = 0;
  pulse();
}

retry?.addEventListener("click", () => {
  if (retry.hidden || answeringPress || queuedPress || !canCheck()) return;
  requestCheck(performance.now(), true);
  schedule();
});
retry?.addEventListener("blur", () => {
  if (!hasFailure()) setHidden(retry, true);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") resumeChecks();
  else suspendChecks();
});
addEventListener("pagehide", suspendChecks);
addEventListener("pageshow", (event) => {
  if (event.persisted) resumeChecks();
});
addEventListener("focus", () => pulse());
resumeChecks();
