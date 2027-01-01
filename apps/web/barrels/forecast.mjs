// GMS forecast and warnings on the barrels.gd home page (#2552).
// The Weather tile leads visitors to the official source while the check is
// pending or scripts are off. The card opens for alerts or a failed check.

import { API_ORIGIN as BUILD_API_ORIGIN } from "./api-config.mjs";
import {
  ALERTS_UNKNOWN_TEXT,
  alertsRoute,
  forecastRoute,
  NO_ALERTS_TEXT,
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
  high.hidden = day.high === null;
  high.textContent = day.high === null ? "" : `${Math.round(day.high)}°`;
  const name = day.weekday || day.date;
  tile.querySelector("[data-forecast-line]").textContent = [
    day.high === null ? name : `High for ${name}`,
    day.summary,
  ]
    .filter(Boolean)
    .join(". ");
}

function renderForecast(tile, forecast) {
  if (forecast) {
    // Empty, not deleted: load() finds the tile by this attribute.
    tile.dataset.forecast = "";
    renderDay(tile, forecast.days[0]);
    return;
  }
  tile.dataset.forecast = "unavailable";
  tile.querySelector("[data-forecast-high]").hidden = true;
  tile.querySelector("[data-forecast-line]").textContent = UNAVAILABLE_TEXT;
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

function alertItem({ colour, level, headline, issued, validUntil, starts }) {
  const item = document.createElement("li");
  const chip = document.createElement("span");
  chip.className = "warning-level";
  chip.dataset.warningColour = colour;
  chip.append(warningIcon(), level);
  const title = document.createElement("strong");
  title.textContent = headline;
  const details = document.createElement("small");
  details.textContent = [
    "Grenada Meteorological Service",
    issued && `Issued ${issued}`,
    starts && `Starts ${starts}`,
    validUntil && `Valid until ${validUntil}`,
  ]
    .filter(Boolean)
    .join(" · ");
  item.append(chip, title, details);
  return item;
}

function alertsHeading(alerts) {
  if (alerts.some(({ level }) => level === "All clear"))
    return "Weather alerts and updates";
  const hasWarning = alerts.some(
    ({ colour }) => colour !== "green" && colour !== "grey"
  );
  const hasAlert = alerts.some(
    ({ colour }) => colour === "green" || colour === "grey"
  );
  const title = hasWarning ? "Weather warnings" : "Weather alerts";
  const subject = hasWarning && hasAlert ? `${title} and alerts` : title;
  return alerts.some(({ starts }) => starts) ? subject : `${subject} in force`;
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

let shownAlerts = [];

function renderAlerts(card, status, result) {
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
              : old.headline === fresh.headline
          )
      );
      shownAlerts = [...shownAlerts, ...missing].sort(
        (a, b) => a.rank - b.rank
      );
    }
  }
  const hasAlerts = shownAlerts.length > 0;
  const quiet = Boolean(result && !hasAlerts);
  const title = card.querySelector("[data-forecast-alerts-title]");
  const note = card.querySelector("[data-forecast-alerts-note]");
  const list = card.querySelector("[data-forecast-alerts]");
  const announcement = document.querySelector(
    "[data-forecast-alerts-announcement]"
  );
  let heading = alertsHeading(shownAlerts);
  if (!result || result.incomplete) {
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
  if (JSON.stringify(previous) !== JSON.stringify(shownAlerts))
    list.replaceChildren(...shownAlerts.map(alertItem));
  list.hidden = !hasAlerts;
  note.hidden = !message;
  setText(note, message);
  if (!quiet) setText(title, heading);
  card.hidden = quiet;
  let tileLine = NO_ALERTS_TEXT;
  if (hasAlerts) tileLine = "See the warnings above.";
  if (!result || result.incomplete) tileLine = ALERTS_UNKNOWN_TEXT;
  setText(status, tileLine);
  setText(
    announcement,
    quiet
      ? NO_ALERTS_TEXT
      : [
          `${heading}.`,
          message,
          ...shownAlerts.map(({ level, headline }) => `${level}. ${headline}.`),
        ]
          .filter(Boolean)
          .join(" ")
  );
}

async function readSiteTime() {
  // The API's Date header is not exposed across origins. Use the static
  // site's HTTP clock, never the visitor's wall clock. Read it only for alerts
  // with an expiry or start to interpret.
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

// Only the newest read may write: an older answer that arrives later could hide
// a warning.
let newest = 0;

async function load() {
  const tile = document.querySelector("[data-forecast]");
  const card = document.querySelector("[data-forecast-alerts-card]");
  if (!(tile && card)) return;
  const status = tile.querySelector("[data-forecast-alerts-status]");
  newest += 1;
  const run = newest;
  // Each shows as soon as it is read: a warning never waits for the forecast.
  await Promise.all([
    getJson(forecastRoute(API_ORIGIN)).then((body) => {
      if (run === newest) renderForecast(tile, parseForecast(body));
    }),
    getJson(alertsRoute(API_ORIGIN)).then(async (body) => {
      if (run !== newest) return;
      const timed =
        Array.isArray(body?.data) &&
        body.data.some(
          (item) =>
            Array.isArray(item?.info) &&
            item.info.some(
              (part) => part?.expires || part?.onset || part?.effective
            )
        );
      const now = timed ? await readSiteTime() : Number.NaN;
      if (run === newest) renderAlerts(card, status, parseAlerts(body, now));
    }),
  ]);
}

// getJson never rejects, and the static tile already names the official source.
void load();
// Back and Forward can bring the page back as it was, with old warnings on it.
addEventListener("pageshow", (event) => {
  if (event.persisted) void load();
});
