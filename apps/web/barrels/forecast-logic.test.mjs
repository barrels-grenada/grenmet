import assert from "node:assert/strict";
import test from "node:test";
import {
  ATTRIBUTION,
  alertsLine,
  alertsRoute,
  forecastRoute,
  GMS_SITE_URL,
  parseAlerts,
  parseForecast,
  UNAVAILABLE_TEXT,
  UNNAMED_ALERT_TEXT,
} from "./forecast-logic.mjs";

const SITE_URL_PATTERN = /^https:\/\/weather\.barrels\.gd\/?$/u;
const SERVICE_NAME = /Grenada Meteorological Service/u;

const period = (date, overrides = {}) => ({
  date,
  high: 31,
  low: 24,
  conditions: [{ icon: "sun", value: "Mostly sunny", label: "Weather type" }],
  ...overrides,
});
const forecast = (periods) => ({
  as_of: "2026-12-17T10:00:00Z",
  base_date: "2026-12-17",
  periods,
});

test("routes use the public GMS endpoints on the API origin", () => {
  assert.equal(
    forecastRoute("https://api.barrels.gd"),
    "https://api.barrels.gd/api/v1/wxproducts/public/forecast"
  );
  assert.equal(
    alertsRoute("https://api.barrels.gd"),
    "https://api.barrels.gd/api/cap/latest-active"
  );
});

test("attribution names GMS and the link goes to the GMS site", () => {
  assert.equal(ATTRIBUTION, "Forecast by the Grenada Meteorological Service");
  assert.match(GMS_SITE_URL, SITE_URL_PATTERN);
});

test("parseForecast keeps GMS values exactly and labels the days", () => {
  const result = parseForecast(
    forecast([period("2026-12-17"), period("2026-12-18", { high: 30 })])
  );
  assert.equal(result.days.length, 2);
  assert.deepEqual(result.days[0], {
    date: "2026-12-17",
    weekday: "Thursday",
    summary: "Mostly sunny",
    high: 31,
    low: 24,
  });
  assert.equal(result.days[1].high, 30);
});

test("parseForecast tolerates missing temperatures and conditions", () => {
  const result = parseForecast(
    forecast([
      period("2026-12-17", { high: null, low: null, conditions: [] }),
      period("2026-12-18"),
    ])
  );
  assert.equal(result.days[0].summary, "");
  assert.equal(result.days[0].high, null);
});

test("parseForecast shows nothing when every period is empty", () => {
  const empty = { high: null, low: null, conditions: [] };
  assert.equal(
    parseForecast(
      forecast([period("2026-12-17", empty), period("2026-12-18", empty)])
    ),
    null
  );
});

test("parseAlerts skips null items", () => {
  assert.deepEqual(parseAlerts({ data: [null, alert()] }).length, 1);
});

test("parseForecast rejects anything that is not a forecast", () => {
  for (const bad of [
    null,
    undefined,
    "x",
    {},
    { periods: [] },
    { periods: "no" },
  ])
    assert.equal(parseForecast(bad), null);
  assert.equal(parseForecast(forecast([{ date: 5 }])), null);
});

const alert = (overrides = {}, info = {}) => ({
  identifier: "gms-1",
  status: "Actual",
  msg_type: "Alert",
  info: [
    {
      event: "High surf",
      headline: "High surf advisory",
      severity: "Moderate",
      ...info,
    },
  ],
  ...overrides,
});

test("parseAlerts lists active Actual alerts and drops tests and cancels", () => {
  const result = parseAlerts({
    data: [
      alert(),
      alert({ identifier: "t", status: "Test" }),
      alert({ identifier: "c", msg_type: "Cancel" }),
      alert({ identifier: "d", status: "Draft" }),
    ],
  });
  assert.deepEqual(
    result.map((a) => a.headline),
    ["High surf advisory"]
  );
  assert.equal(result[0].severity, "Moderate");
});

test("parseAlerts returns an empty list for a quiet day and null for a bad body", () => {
  assert.deepEqual(parseAlerts({ data: [] }), []);
  assert.equal(parseAlerts(null), null);
  assert.equal(parseAlerts({}), null);
});

test("parseAlerts falls back to the event when there is no headline", () => {
  const [result] = parseAlerts({ data: [alert({}, { headline: "" })] });
  assert.equal(result.headline, "High surf");
});

test("a warning in force without a title is still a warning", () => {
  for (const nameless of [
    alert({}, { headline: "", event: "" }),
    alert({ info: [] }),
    alert({ info: undefined }),
  ]) {
    const alerts = parseAlerts({ data: [nameless] });
    assert.deepEqual(
      alerts.map(({ headline }) => headline),
      [UNNAMED_ALERT_TEXT]
    );
    assert.equal(alertsLine(alerts), "", "never the line for a quiet day");
  }
  assert.deepEqual(
    parseAlerts({ data: [alert({ info: [], msg_type: "Cancel" })] }),
    []
  );
});

test("the unavailable text points to GMS and never invents a forecast", () => {
  assert.match(UNAVAILABLE_TEXT, SERVICE_NAME);
});
