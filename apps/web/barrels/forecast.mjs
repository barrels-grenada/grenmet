// GMS forecast and warnings on the barrels.gd home page (#2552): the Weather
// tile and, while a warning is in force, a card above the apps.
// Progressive enhancement: the static tile already names GMS and links to its
// site, so with scripts off or the API down the visitor still gets the
// official source. This script only fills in the published forecast and the
// active warnings, shown as GMS publishes them (ADR-0033).

import { API_ORIGIN as BUILD_API_ORIGIN } from "./api-config.mjs";
import {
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
  if (day.high !== null) {
    high.textContent = `${Math.round(day.high)}°`;
    high.hidden = false;
  }
  const name = day.weekday || day.date;
  tile.querySelector("[data-forecast-line]").textContent = [
    day.high === null ? name : `High for ${name}`,
    day.summary,
  ]
    .filter(Boolean)
    .join(". ");
}

function renderAlerts(card, status, alerts) {
  // Null: the warnings could not be read, so nothing is claimed about them.
  if (alerts === null) return;
  if (alerts.length === 0) {
    status.textContent = NO_ALERTS_TEXT;
    return;
  }
  const list = card.querySelector("[data-forecast-alerts]");
  for (const { headline, severity } of alerts) {
    const item = document.createElement("li");
    item.textContent = headline;
    if (severity) item.dataset.severity = severity;
    list.append(item);
  }
  card.hidden = false;
}

async function load() {
  const tile = document.querySelector("[data-forecast]");
  const card = document.querySelector("[data-forecast-alerts-card]");
  if (!(tile && card)) return;
  const status = tile.querySelector("[data-forecast-alerts-status]");
  const [forecastBody, alertsBody] = await Promise.all([
    getJson(forecastRoute(API_ORIGIN)),
    getJson(alertsRoute(API_ORIGIN)),
  ]);
  const forecast = parseForecast(forecastBody);
  if (forecast) renderDay(tile, forecast.days[0]);
  else
    tile.querySelector("[data-forecast-line]").textContent = UNAVAILABLE_TEXT;
  renderAlerts(card, status, parseAlerts(alertsBody));
}

// getJson never rejects, and the static tile already names the official source.
void load();
