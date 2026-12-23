// GMS forecast and warnings card on the barrels.gd home page (#2552).
// Progressive enhancement: the static card already names GMS and links to its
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

function text(tag, value, className) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

const degrees = (value) => (value === null ? "–" : `${Math.round(value)}°`);

function renderDays(list, days) {
  list.replaceChildren();
  for (const day of days) {
    const item = document.createElement("li");
    item.append(
      text("strong", day.weekday || day.date),
      text("span", day.summary),
      text("span", `High ${degrees(day.high)}, low ${degrees(day.low)}`)
    );
    list.append(item);
  }
}

function renderAlerts(list, status, alerts) {
  list.replaceChildren();
  if (alerts === null) {
    status.textContent = "";
    return;
  }
  status.textContent = alerts.length === 0 ? NO_ALERTS_TEXT : "";
  for (const alert of alerts) {
    const item = text("li", alert.headline);
    if (alert.severity) item.dataset.severity = alert.severity;
    list.append(item);
  }
}

async function load() {
  const card = document.querySelector("#gms-forecast");
  if (!card) return;
  const days = card.querySelector("[data-forecast-days]");
  const alertList = card.querySelector("[data-forecast-alerts]");
  const alertStatus = card.querySelector("[data-forecast-alerts-status]");
  const status = card.querySelector("[data-forecast-status]");
  const [forecastBody, alertsBody] = await Promise.all([
    getJson(forecastRoute(API_ORIGIN)),
    getJson(alertsRoute(API_ORIGIN)),
  ]);
  const forecast = parseForecast(forecastBody);
  if (forecast) {
    renderDays(days, forecast.days);
    status.textContent = "";
    days.hidden = false;
  } else {
    // GMS data unavailable: say so and keep pointing at the official site.
    days.hidden = true;
    status.textContent = UNAVAILABLE_TEXT;
  }
  renderAlerts(alertList, alertStatus, parseAlerts(alertsBody));
}

// getJson never rejects, and the static card already names the official source.
void load();
