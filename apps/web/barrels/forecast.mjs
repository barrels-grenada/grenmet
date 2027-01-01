// GMS forecast and warnings on the barrels.gd home page (#2552).
// The Weather tile leads visitors to the official source while the check is
// pending or scripts are off. The card opens for alerts or a failed check.

import { API_ORIGIN as BUILD_API_ORIGIN } from "./api-config.mjs";
import {
  ALERTS_UNKNOWN_TEXT,
  alertsRoute,
  forecastRoute,
  formatSiteTime,
  NO_ALERTS_TEXT,
  OTHER_PARTS_TEXT,
  parseAlerts,
  parseForecast,
  UNAVAILABLE_TEXT,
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

function partDetails({ issuer, issued, validUntil, starts, startLabel }) {
  return [
    issuer,
    issued && `Issued ${issued}`,
    starts && `${startLabel} ${starts}`,
    validUntil && `Valid until ${validUntil}`,
  ].filter(Boolean);
}

function spokenPart(part) {
  const details = [part.level, part.headline, ...partDetails(part)].join(". ");
  return part.guidance ? `${details}. ${part.guidance}` : `${details}.`;
}

function alertPart(part) {
  const { colour, level, headline, guidance } = part;
  const block = document.createElement("div");
  block.className = "warning-part";
  const chip = document.createElement("span");
  chip.className = "warning-level";
  chip.dataset.warningColour = colour;
  chip.append(warningIcon(), level);
  const title = document.createElement("strong");
  title.textContent = headline;
  const details = document.createElement("small");
  details.textContent = partDetails(part).join(" · ");
  block.append(chip, title, details);
  if (guidance) {
    const explanation = document.createElement("p");
    explanation.textContent = guidance;
    block.append(explanation);
  }
  return block;
}

function alertItem({ parts, hasOtherParts }) {
  const item = document.createElement("li");
  item.append(...parts.map(alertPart));
  if (hasOtherParts) {
    const note = document.createElement("p");
    note.textContent = OTHER_PARTS_TEXT;
    item.append(note);
  }
  return item;
}

function alertsHeading(parts) {
  // An All Clear for one area never takes "warnings" out of the heading.
  const hasWarning = parts.some(
    ({ colour }) => colour !== "green" && colour !== "grey"
  );
  if (parts.some(({ guidance }) => guidance))
    return hasWarning
      ? "Weather warnings and updates"
      : "Weather alerts and updates";
  const hasAlert = parts.some(
    ({ colour }) => colour === "green" || colour === "grey"
  );
  const title = hasWarning ? "Weather warnings" : "Weather alerts";
  const subject = hasWarning && hasAlert ? `${title} and alerts` : title;
  return parts.every(({ inEffect }) => inEffect)
    ? `${subject} in force`
    : subject;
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

function renderAlerts(card, status, result, now) {
  const previous = shownAlerts;
  if (result) {
    shownAlerts = result.alerts;
    if (result.incomplete) {
      // Keep previously seen alerts that the partial answer could not confirm.
      const missing = previous.filter(
        (old) =>
          !shownAlerts.some((fresh) =>
            old.identifier
              ? old.identifier === fresh.identifier
              : old.parts[0].headline === fresh.parts[0].headline
          )
      );
      shownAlerts = [...shownAlerts, ...missing].sort(
        (a, b) => a.rank - b.rank
      );
    }
  }
  const complete = Boolean(result && !result.incomplete);
  if (complete) lastChecked = formatSiteTime(now);
  const hasAlerts = shownAlerts.length > 0;
  const quiet = complete && !hasAlerts;
  const title = card.querySelector("[data-forecast-alerts-title]");
  const note = card.querySelector("[data-forecast-alerts-note]");
  const list = card.querySelector("[data-forecast-alerts]");
  let heading = alertsHeading(shownAlerts.flatMap(({ parts }) => parts));
  if (!complete) {
    heading = hasAlerts
      ? "Last reported weather alerts"
      : "We could not check for warnings";
  }
  let message = "";
  if (!result) {
    message = hasAlerts
      ? "The newest check failed. These alerts may have changed. Check the Alert hub for the current warnings."
      : "This is not the same as no warnings. Check the Alert hub.";
  } else if (result.incomplete) {
    message =
      "The newest check was incomplete. Check the Alert hub for the current warnings.";
  }
  if (message && lastChecked) message += ` Last checked ${lastChecked}.`;
  if (JSON.stringify(previous) !== JSON.stringify(shownAlerts))
    list.replaceChildren(...shownAlerts.map(alertItem));
  setHidden(list, !hasAlerts);
  setHidden(note, !message);
  setText(note, message);
  if (!quiet) setText(title, heading);
  setHidden(card, quiet);
  let tileLine = NO_ALERTS_TEXT;
  if (hasAlerts) tileLine = "See the warnings above.";
  if (!complete) tileLine = ALERTS_UNKNOWN_TEXT;
  setText(status, tileLine);
  return quiet
    ? NO_ALERTS_TEXT
    : [
        `${heading}.`,
        message,
        ...shownAlerts.flatMap(({ parts, hasOtherParts }) => [
          ...parts.map(spokenPart),
          hasOtherParts && OTHER_PARTS_TEXT,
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

const retry = document.querySelector("[data-forecast-retry]");
let forecastFailed = false;
let alertsFailed = false;

const hasFailure = () => forecastFailed || alertsFailed;

async function load(canRender, retrying) {
  const tile = document.querySelector("[data-forecast]");
  const card = document.querySelector("[data-forecast-alerts-card]");
  if (!(tile && card)) return;
  const status = tile.querySelector("[data-forecast-alerts-status]");
  const announcement = document.querySelector(
    "[data-forecast-alerts-announcement]"
  );
  const readForecast = !retrying || forecastFailed;
  const readAlerts = !retrying || alertsFailed;
  let alertsMessage = "";
  // Each shows as soon as it is read: a warning never waits for the forecast.
  await Promise.all([
    readForecast &&
      getJson(forecastRoute(API_ORIGIN)).then((body) => {
        if (!canRender()) return;
        const forecast = parseForecast(body);
        forecastFailed = !forecast;
        renderForecast(tile, forecast);
      }),
    readAlerts &&
      getJson(alertsRoute(API_ORIGIN)).then(async (body) => {
        if (!canRender()) return;
        const now = Array.isArray(body?.data)
          ? await readSiteTime()
          : Number.NaN;
        if (!canRender()) return;
        const result = parseAlerts(body, now);
        alertsFailed = !result || result.incomplete;
        alertsMessage = renderAlerts(card, status, result, now);
        if (!retrying && alertsMessage !== alertAnnouncement) {
          setText(announcement, alertsMessage);
          alertAnnouncement = alertsMessage;
        }
      }),
  ]);
  if (!canRender()) return;
  if (retry) {
    if (retrying && !hasFailure() && document.activeElement === retry)
      tile.focus();
    // Let keyboard focus leave naturally if the background check recovered.
    setHidden(retry, !hasFailure() && document.activeElement !== retry);
  }
  if (retrying) {
    const forecastResult = forecastFailed
      ? UNAVAILABLE_TEXT
      : "Forecast updated.";
    const result = [readForecast && forecastResult, readAlerts && alertsMessage]
      .filter(Boolean)
      .join(" ");
    // Replace even an identical result so an explicit retry gets one response.
    announcement.replaceChildren(result);
    if (readAlerts) alertAnnouncement = alertsMessage;
  }
}

// Use the CAP hub's five-minute staleness threshold for this feed.
const CHECK_EVERY_MS = 5 * 60 * 1000;
let suspended = true;
let timer;
let reading = false;
let readOnReturn = false;

const canCheck = () => !suspended && document.visibilityState === "visible";

async function check(retrying = false) {
  if (reading || !canCheck()) return;
  reading = true;
  readOnReturn = false;
  if (retrying) retry.setAttribute("aria-disabled", "true");
  try {
    // If the page returns mid-read, discard that answer and check once more
    // after it settles. Leaving the page never aborts the running read.
    await load(() => canCheck() && !readOnReturn, retrying);
  } finally {
    if (retrying) retry.removeAttribute("aria-disabled");
    reading = false;
    if (readOnReturn) void check();
  }
}

function restartTimer() {
  clearInterval(timer);
  timer = setInterval(check, CHECK_EVERY_MS);
}

retry?.addEventListener("click", () => {
  if (!(hasFailure() && canCheck())) return;
  restartTimer();
  void check(true);
});

retry?.addEventListener("blur", () => {
  if (!hasFailure()) setHidden(retry, true);
});

function suspendChecks() {
  suspended = true;
  clearInterval(timer);
}

function resumeChecks() {
  // A restore can fire both visibilitychange and pageshow. Only the first
  // visible event after suspension starts a check and an interval.
  if (!suspended || document.visibilityState !== "visible") return;
  suspended = false;
  if (reading) readOnReturn = true;
  else void check();
  restartTimer();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") resumeChecks();
  else suspendChecks();
});
addEventListener("pagehide", suspendChecks);
addEventListener("pageshow", (event) => {
  if (event.persisted) resumeChecks();
});
resumeChecks();
