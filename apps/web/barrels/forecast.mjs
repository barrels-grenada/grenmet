// GMS forecast and warnings on the barrels.gd home page (#2552): the Weather
// tile and, while a warning is in force, a card above the apps.
// Progressive enhancement: the static tile already names GMS and links to its
// site, so with scripts off or the API down the visitor still gets the
// official source. This script only fills in the published forecast and the
// active warnings, shown as GMS publishes them (ADR-0033).

import { API_ORIGIN as BUILD_API_ORIGIN } from "./api-config.mjs";
import {
  alertsLine,
  alertsRoute,
  forecastRoute,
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

function renderAlerts(card, status, alerts) {
  status.textContent = alertsLine(alerts);
  const items = (alerts ?? []).map(({ headline, severity }) => {
    const item = document.createElement("li");
    item.textContent = headline;
    if (severity) item.dataset.severity = severity;
    return item;
  });
  card.querySelector("[data-forecast-alerts]").replaceChildren(...items);
  card.hidden = items.length === 0;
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
    getJson(alertsRoute(API_ORIGIN)).then((body) => {
      if (run === newest) renderAlerts(card, status, parseAlerts(body));
    }),
  ]);
}

// getJson never rejects, and the static tile already names the official source.
void load();
// Back and Forward can bring the page back as it was, with old warnings on it.
addEventListener("pageshow", (event) => {
  if (event.persisted) void load();
});
