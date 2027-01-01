import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  severityLevel,
  WARNING_SEVERITY_RANK,
  warningLevelHeading,
} from "../../../packages/gms/src/warning-levels.ts";
import {
  ATTRIBUTION,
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
const LIGHT_TOKENS = /:root\s*\{([^}]+)\}/u;
const DARK_TOKENS = /\.gm-site\.dark\s*\{([^}]+)\}/u;
const TOKEN_ALIAS = /^var\((--[\w-]+)\)$/u;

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
  const { alerts } = parseAlerts({
    data: [
      alert(),
      alert({ identifier: "t", status: "Test" }),
      alert({ identifier: "c", msg_type: "Cancel" }),
      alert({ identifier: "d", status: "Draft" }),
    ],
  });
  assert.deepEqual(
    alerts.map((a) => a.headline),
    ["High surf advisory"]
  );
  assert.equal(alerts[0].colour, "yellow");
});

test("parseAlerts returns an empty list for a quiet day and null for a bad body", () => {
  assert.deepEqual(parseAlerts({ data: [] }), {
    alerts: [],
    incomplete: false,
  });
  assert.equal(parseAlerts(null), null);
  assert.equal(parseAlerts({}), null);
});

test("parseAlerts falls back to the event when there is no headline", () => {
  const {
    alerts: [result],
  } = parseAlerts({ data: [alert({}, { headline: "" })] });
  assert.equal(result.headline, "High surf");
});

test("a warning in force without a title is still a warning", () => {
  for (const nameless of [
    alert({}, { headline: "", event: "" }),
    alert({ info: [] }),
    alert({ info: undefined }),
    alert({}, { headline: 3, event: "  " }),
  ]) {
    const { alerts } = parseAlerts({ data: [nameless] });
    assert.deepEqual(
      alerts.map(({ headline }) => headline),
      [UNNAMED_ALERT_TEXT]
    );
  }
  assert.deepEqual(
    parseAlerts({ data: [alert({ info: [], msg_type: "Cancel" })] }),
    { alerts: [], incomplete: false }
  );
});

test("the unavailable text points to GMS and never invents a forecast", () => {
  assert.match(UNAVAILABLE_TEXT, SERVICE_NAME);
});

const capSeverities = [
  ["Extreme", "red", "Red · Take action now"],
  ["Severe", "amber", "Orange · Be prepared"],
  ["Moderate", "yellow", "Yellow · Be aware"],
  ["Minor", "green", "Green alert"],
  ["Unknown", "grey", "Severity not stated"],
];

const parseOne = (entry) => parseAlerts({ data: [entry] }).alerts[0];

for (const [severity, colour, heading] of capSeverities) {
  test(`CAP ${severity} is shown as ${heading} and agrees with the GMS package`, () => {
    const item = parseOne(alert({}, { severity }));
    assert.equal(item.colour, colour);
    assert.equal(item.level, heading);
    assert.equal(item.level, warningLevelHeading(severityLevel(severity)));
    assert.equal(item.rank, WARNING_SEVERITY_RANK[severity]);
  });
}

function cssTokens(block) {
  return Object.fromEntries(
    Array.from(block.matchAll(/(--[\w-]+):\s*([^;]+);/gu), (match) =>
      match.slice(1)
    )
  );
}

test("the copied chip colours resolve to the GMS values in both themes", async () => {
  const foundation = await readFile(
    new URL("../../../packages/gms/src/styles/foundation.css", import.meta.url),
    "utf8"
  );
  const css = await readFile(new URL("./home.css", import.meta.url), "utf8");
  const light = cssTokens(foundation.match(LIGHT_TOKENS)[1]);
  const dark = cssTokens(foundation.match(DARK_TOKENS)[1]);
  for (const tokens of [light, { ...light, ...dark }]) {
    const resolve = (name) => {
      const value = tokens[name];
      const alias = TOKEN_ALIAS.exec(value);
      return alias ? resolve(alias[1]) : value;
    };
    for (const [, colour] of capSeverities) {
      const selector = `.gms-alerts [data-warning-colour="${colour}"]`;
      const blocks = css.split(selector).slice(1);
      assert.equal(blocks.length, 1, selector);
      assert.deepEqual(cssTokens(blocks[0].split("}")[0]), {
        "--warning-background": resolve(`--gm-warning-${colour}-bg`),
        "--warning-foreground": resolve(`--gm-warning-${colour}-fg`),
      });
    }
  }
});

test("missing, misspelt and non-string severities stay grey", () => {
  const data = [
    undefined,
    "extreme",
    "Sevre",
    0,
    ["Extreme"],
    "constructor",
  ].map((severity) => alert({}, { severity }));
  const { alerts } = parseAlerts({ data });
  assert.equal(alerts.length, data.length);
  for (const item of alerts) {
    assert.equal(item.colour, "grey");
    assert.equal(item.level, "Severity not stated");
  }
});

test("alerts sort strongest first and preserve feed order among equal levels", () => {
  const severities = "? Minor Severe Moderate Extreme Severe ?".split(" ");
  const data = severities.map((severity, index) =>
    alert({}, { severity, headline: String(index) })
  );
  const { alerts } = parseAlerts({ data });
  assert.deepEqual(
    alerts.map(({ headline }) => headline),
    ["4", "2", "5", "3", "1", "0", "6"]
  );
});

test("a CAP alert uses the strongest block's headline and expiry, and the alert's sent time", () => {
  const earlyExpiry = "2026-12-17T16:15:00+00:00";
  const laterExpiry = "2026-12-18T00:00:00Z";
  const item = parseOne(
    alert({
      sent: "2026-12-17T02:30:00Z",
      info: [
        { severity: "Minor", headline: "Small surf", expires: laterExpiry },
        { severity: "Extreme", headline: "High surf", expires: earlyExpiry },
        { severity: "Extreme", headline: "Another area" },
      ],
    })
  );
  assert.equal(item.colour, "red");
  assert.equal(item.headline, "High surf");
  assert.equal(item.issued, "16 Dec 2026, 22:30 Grenada time");
  assert.equal(item.validUntil, "17 Dec 2026, 12:15 Grenada time");
});

test("missing, invalid and timezone-less times are omitted", () => {
  const noZone = "2026-12-17T02:30:00";
  const badDate = "2026-02-30T02:30:00Z";
  for (const time of [undefined, null, 1, "tomorrow", noZone, badDate]) {
    const { issued, validUntil } = parseOne(
      alert(
        { sent: time },
        { expires: time, effective: "2026-12-17T02:30:00Z" }
      )
    );
    assert.equal(issued, "");
    assert.equal(validUntil, "");
  }
});

test("unreadable entries never look like an empty list", () => {
  for (const unreadable of [null, {}, { status: "Actul" }]) {
    assert.equal(parseAlerts({ data: [unreadable] }), null);
    const result = parseAlerts({ data: [unreadable, alert()] });
    assert.equal(result.incomplete, true);
    assert.equal(result.alerts.length, 1);
  }
  const malformed = parseAlerts({ data: [alert({ msg_type: 2 })] });
  assert.equal(malformed.incomplete, true);
  assert.equal(malformed.alerts[0].level, "Yellow · Be aware");
});

const at = (clock) => `2026-10-18T${clock}:00Z`;
const feedTime = Date.parse(at("14:00"));

const partsTable = JSON.parse(
  await readFile(
    new URL(
      "../../../packages/gms/src/warning-parts.cases.json",
      import.meta.url
    ),
    "utf8"
  )
);

for (const row of partsTable.cases) {
  test(`partToTell: ${row.name}`, () => {
    const info = row.parts.map((part, sequence) => ({
      headline: part.id,
      severity: part.severity,
      effective: part.from && at(part.from),
      expires: part.until && at(part.until),
      language: part.language,
      response_types: part.responses,
      sequence,
    }));
    const {
      alerts: [item],
    } = parseAlerts({ data: [alert({ info })] }, Date.parse(at(row.now)));
    assert.equal(item.headline, row.toTell);
    const selected = info.find(({ headline }) => headline === row.toTell);
    const level = selected.response_types?.includes("AllClear")
      ? "all-clear"
      : severityLevel(selected.severity);
    assert.equal(item.level, warningLevelHeading(level));
  });
}

test("at the minute of expiry, an ended red block gives way to yellow", () => {
  const data = [
    alert({
      info: [
        { headline: "Red", severity: "Extreme", expires: at("14:00") },
        { headline: "Yellow", severity: "Moderate", expires: at("15:00") },
      ],
    }),
  ];
  assert.equal(parseAlerts({ data }, feedTime - 1).alerts[0].headline, "Red");
  assert.equal(parseAlerts({ data }, feedTime).alerts[0].headline, "Yellow");
  assert.equal(parseAlerts({ data }).alerts[0].headline, "Red");
});

test("an All Clear follows grey and uses the package's All clear words and the green pair", () => {
  const data = [
    alert({}, { severity: "Severe", response_types: ["AllClear"] }),
    alert({}, { severity: "Unknown" }),
  ];
  const { alerts } = parseAlerts({ data }, feedTime);
  assert.equal(alerts[0].colour, "grey");
  assert.equal(alerts[1].colour, "green");
  assert.equal(alerts[1].level, warningLevelHeading("all-clear"));
});

test("unreadable part fields keep the warning and a readable onset or effective time", () => {
  const info = [
    null,
    {
      language: 1,
      sequence: {},
      response_types: "AllClear",
      expires: true,
      severity: "Extreme",
      headline: "Surge",
      onset: at("18:00"),
      effective: at("16:00"),
    },
    { severity: "Severe", headline: "Lower" },
  ];
  const data = [alert({ info })];
  assert.equal(
    parseAlerts({ data }, feedTime).alerts[0].starts,
    "18 Oct 2026, 14:00 Grenada time"
  );
  info[1].onset = [];
  const [item] = parseAlerts({ data }, feedTime).alerts;
  assert.equal(item.headline, "Surge");
  assert.equal(item.starts, "18 Oct 2026, 12:00 Grenada time");
});
