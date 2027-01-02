import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import {
  severityLevel,
  WARNING_SEVERITY_RANK,
  warningLevelHeading,
} from "../../../packages/gms/src/warning-levels.ts";
import * as rules from "./forecast-logic.mjs";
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

const feed = (...data) => ({ count: data.length, data });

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
    alerts.map((a) => a.parts[0].headline),
    ["High surf advisory"]
  );
  assert.equal(alerts[0].parts[0].colour, "yellow");
});

test("parseAlerts returns an empty list for a quiet day and null for a bad body", () => {
  assert.deepEqual(parseAlerts(feed()), {
    alerts: [],
    incomplete: false,
    moments: [],
    ended: [],
  });
  assert.equal(parseAlerts(null), null);
  assert.equal(parseAlerts({}), null);
});

test("parseAlerts falls back to the event when there is no headline", () => {
  const {
    alerts: [result],
  } = parseAlerts({ data: [alert({}, { headline: "" })] });
  assert.equal(result.parts[0].headline, "High surf");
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
      alerts.map(({ parts }) => parts[0].headline),
      [UNNAMED_ALERT_TEXT]
    );
  }
  assert.deepEqual(parseAlerts(feed(alert({ info: [], msg_type: "Cancel" }))), {
    alerts: [],
    incomplete: false,
    moments: [],
    ended: [],
  });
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

const parseOne = (entry) => parseAlerts(feed(entry)).alerts[0].parts[0];

for (const [severity, colour, heading] of capSeverities) {
  test(`CAP ${severity} is shown as ${heading} and agrees with the GMS package`, () => {
    const item = parseOne(alert({}, { severity }));
    assert.equal(item.colour, colour);
    assert.equal(item.level, heading);
    assert.equal(item.level, warningLevelHeading(severityLevel(severity)));
    assert.equal(
      parseAlerts(feed(alert({}, { severity }))).alerts[0].rank,
      WARNING_SEVERITY_RANK[severity]
    );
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
    assert.equal(item.parts[0].colour, "grey");
    assert.equal(item.parts[0].level, "Severity not stated");
  }
});

test("alerts sort strongest first and preserve feed order among equal levels", () => {
  const severities = "? Minor Severe Moderate Extreme Severe ?".split(" ");
  const data = severities.map((severity, index) =>
    alert({}, { severity, headline: String(index) })
  );
  const { alerts } = parseAlerts({ data });
  assert.deepEqual(
    alerts.map(({ parts }) => parts[0].headline),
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
    assert.equal(parseAlerts(feed(unreadable)), null);
    const result = parseAlerts(feed(unreadable, alert()));
    assert.equal(result.incomplete, true);
    assert.equal(result.alerts.length, 1);
  }
  const malformed = parseAlerts(feed(alert({ msg_type: 2 })));
  assert.equal(malformed.incomplete, true);
  assert.equal(malformed.alerts[0].parts[0].level, "Yellow · Be aware");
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

// Load the shared package rules in Node. Its bundler resolves the extensionless
// import, so use the source file URL when exercising it outside that bundler.
const gmsPartsPath = new URL(
  "../../../packages/gms/src/warning-parts.ts",
  import.meta.url
);
const sharedParts = await readFile(gmsPartsPath, "utf8");
const { partInEffect, partToTell, partLevel, otherParts } = await import(
  `data:text/javascript,${encodeURIComponent(
    stripTypeScriptTypes(sharedParts).replace(
      '"./warning-levels"',
      JSON.stringify(new URL("./warning-levels.ts", gmsPartsPath).href)
    )
  )}`
);

for (const row of partsTable.cases) {
  test(`CAP parts: ${row.name}`, () => {
    const now = new Date(at(row.now));
    const info = row.parts.map((part, sequence) => ({
      headline: part.id,
      severity: part.severity,
      effective: part.from && at(part.from),
      expires: part.until && at(part.until),
      language: part.language,
      response_types: part.responses,
      areas: part.areas.map((area_desc) => ({ area_desc })),
      sequence,
    }));
    const body = feed(alert({ info }));
    const inEffect = partInEffect(info, now);
    const told = partToTell(info, now);
    assert.equal(inEffect?.headline ?? null, row.inEffect);
    assert.equal(told.headline, row.toTell);
    assert.deepEqual(
      otherParts(info, told, now).map((part) => part.headline),
      row.others
    );

    const parts = parseAlerts(body, now.getTime()).alerts.flatMap(
      (item) => item.parts
    );
    // The homepage picks the stronger French part in this shared GMS case.
    const strongerFrench =
      row.name === "a warning that exists in another language only";
    assert.equal(
      parts.find(({ inEffect }) => inEffect)?.headline ?? null,
      strongerFrench ? "fr" : row.inEffect
    );
    for (const part of parts) {
      const source = info.find(({ headline }) => headline === part.headline);
      assert.equal(part.level, warningLevelHeading(partLevel(source)));
    }
    // Retain the overlap with partToTell when it chooses an active part, or
    // the sole future warning. The homepage table covers the different cases.
    if (!strongerFrench && inEffect === told && partLevel(told) !== "all-clear")
      assert.equal(parts[0]?.headline, row.toTell);
    if (row.parts.length === 1 && row.inEffect === null)
      assert.equal(parts[0]?.headline, row.toTell);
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
  assert.equal(
    parseAlerts({ data }, feedTime - 1).alerts[0].parts[0].headline,
    "Red"
  );
  assert.equal(
    parseAlerts({ data }, feedTime).alerts[0].parts[0].headline,
    "Yellow"
  );
  assert.equal(parseAlerts({ data }).alerts[0].parts[0].headline, "Red");
});

test("an All Clear follows grey and uses the package's All clear words and the green pair", () => {
  const data = [
    alert(
      {},
      {
        severity: "Severe",
        response_types: ["AllClear"],
        expires: at("18:00"),
        areas: [{ area_desc: "North" }],
      }
    ),
    alert({}, { severity: "Unknown" }),
  ];
  const { alerts } = parseAlerts(feed(...data), feedTime);
  assert.equal(alerts[0].parts[0].colour, "grey");
  assert.equal(alerts[1].parts[0].colour, "green");
  assert.equal(alerts[1].parts[0].level, warningLevelHeading("all-clear"));
  assert.equal(alerts[1].parts[0].areas, "North");
  assert.equal(alerts[1].parts[0].guidance, "");
});

test("every warning lists its areas in the feed's own words", () => {
  const areasOf = (areas) =>
    parseAlerts(feed(alert({}, { severity: "Severe", areas })), feedTime)
      .alerts[0].parts[0].areas;
  const named = (...names) => names.map((area_desc) => ({ area_desc }));
  assert.equal(areasOf(named("Saint George")), "Saint George");
  assert.equal(
    areasOf(named("Saint George", " Carriacou ", "Saint George")),
    "Saint George, Carriacou"
  );
  for (const none of [undefined, null, "Saint George", [], [{}], named(" ")])
    assert.equal(areasOf(none), "none named");
  assert.equal(
    areasOf([...named("Saint George"), {}]),
    "Saint George, and an area without a name"
  );
});

test("a hidden part for another area is never read as the same warning", () => {
  const part = (area_desc, fields = {}) => ({
    severity: "Severe",
    expires: at("18:00"),
    areas: [{ area_desc }],
    ...fields,
  });
  const shownWith = (...info) =>
    parseAlerts(feed(alert({ info })), feedTime).alerts[0];
  const two = shownWith(
    part("Carriacou", { severity: "Moderate" }),
    part("Saint George")
  );
  assert.deepEqual(
    two.parts.map(({ areas }) => areas),
    ["Saint George"]
  );
  assert.equal(two.otherParts, otherPartsLine);
  const spanish = part("Saint George", { language: "es" });
  assert.equal(shownWith(part("Saint George"), spanish).otherParts, "");
  // A translation with one more area, without a name, is not the same warning.
  spanish.areas = [...spanish.areas, {}];
  assert.equal(
    shownWith(part("Saint George"), spanish).otherParts,
    otherPartsLine
  );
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
    parseAlerts(feed(...data), feedTime).alerts[0].parts[1].starts,
    "18 Oct 2026, 14:00 Grenada time"
  );
  info[1].onset = [];
  const item = parseAlerts(feed(...data), feedTime).alerts[0].parts[1];
  assert.equal(item.headline, "Surge");
  assert.equal(item.starts, "18 Oct 2026, 12:00 Grenada time");
});

test("the public feed requires count and never silently confirms a truncated list", () => {
  assert.equal(parseAlerts({ data: [], count: 2 }), null);
  assert.equal(parseAlerts({ data: [] }).incomplete, true);
  assert.equal(parseAlerts({ data: [null], count: 0 }).incomplete, true);
  for (const count of [undefined, -1, 0, 2, "1"]) {
    const { alerts, incomplete } = parseAlerts({ count, data: [alert()] });
    assert.equal(incomplete, true);
    assert.equal(alerts.length, 1);
  }
});

test("current and coming parts keep their own issuer and later start, and rank as one warning", () => {
  const info = [
    {
      severity: "Moderate",
      headline: "Yellow",
      sender_name: "<Official>",
      onset: at("11:00"),
      effective: at("12:00"),
    },
    {
      severity: "Extreme",
      headline: "Red",
      sender_name: {},
      onset: at("16:00"),
      effective: at("15:00"),
    },
  ];
  const { alerts } = parseAlerts(
    feed(alert({}, { severity: "Severe" }), alert({ info })),
    feedTime
  );
  const [warning] = alerts;
  assert.deepEqual(
    warning.parts.map(({ headline, issuer, starts }) => [
      headline,
      issuer,
      starts,
    ]),
    [
      ["Yellow", "<Official>", "18 Oct 2026, 08:00 Grenada time"],
      [
        "Red",
        "Grenada Meteorological Service",
        "18 Oct 2026, 12:00 Grenada time",
      ],
    ]
  );
  assert.equal(warning.rank, WARNING_SEVERITY_RANK.Extreme);
  assert.equal(warning.otherParts, "");
});

// Clock, feed parts, display order, All Clear wording, heading, tile line, other-parts line.
const dangerPassed = "The danger has passed for these areas.";
const warningsAbove = "See the warnings above.";
const updateAbove = "See the update above.";
const calm = "No active warnings from GMS.";
const moreSerious =
  "A more serious part follows later and may cover other areas. See the Alert hub.";
const otherPartsLine =
  "This warning has other parts, which may cover other areas. See the Alert hub.";
const known = feedTime;
const unknown = Number.NaN;
const block = (headline, severity, from, until, overrides = {}) => ({
  headline,
  severity,
  effective: from && at(from),
  expires: until && at(until),
  ...overrides,
});
const clearPart = (headline, from, until) =>
  block(headline, "Severe", from, until, {
    response_types: ["AllClear"],
    areas: [{ area_desc: "North" }],
  });
const ended = block("Ended red", "Extreme", "09:00", "14:00");
const yellow = block("Yellow now", "Moderate", "11:00", "18:00");
const soon = block("Orange soon", "Severe", "15:00", "18:00");
const later = block("Red later", "Extreme", "16:00", "19:00");
const clearNow = clearPart("Clear now", "13:00", "18:00");
const clearLater = clearPart("Clear later", "14:30", "18:00");

const clearEntry = alert({ info: [clearNow] });
const clearFeed = feed(clearEntry);
const guidanceFor = (body, clock = known) =>
  parseAlerts(body, clock)
    ?.alerts.flatMap(({ parts }) => parts.map(({ guidance }) => guidance))
    .filter(Boolean) ?? [];

for (const [name, clock, overrides] of [
  ["unreadable clock", unknown, {}],
  ["missing count", known, { count: undefined }],
  ["string count", known, { count: "1" }],
  ["wrong count", known, { count: 2 }],
]) {
  test(`All Clear feed: ${name} withholds the sentence`, () => {
    assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
    assert.deepEqual(guidanceFor({ ...clearFeed, ...overrides }, clock), []);
  });
}

for (const [name, overrides] of [
  ["sent ahead of the clock", { sent: at("14:02") }],
  ["unknown status", { status: "Unknown" }],
  ["missing status", { status: undefined }],
  ["acknowledgement", { msg_type: "Ack" }],
  ["error message", { msg_type: "Error" }],
  ["unknown message type", { msg_type: "Unknown" }],
  ["missing info", { info: undefined }],
  ["non-array info", { info: clearNow }],
  ["empty info", { info: [] }],
]) {
  test(`All Clear entry: ${name} withholds the sentence in the whole feed`, () => {
    const changed = { ...clearEntry, ...overrides };
    assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
    assert.deepEqual(guidanceFor(feed(changed)), []);
    assert.deepEqual(guidanceFor(feed(clearEntry, changed)), []);
  });
}

for (const [name, changed] of [
  ["null info item", null],
  ["array info item", []],
  ["expiry at effective", { ...clearNow, expires: clearNow.effective }],
  ["expiry before effective", { ...clearNow, expires: at("12:00") }],
  ["missing expiry", { ...clearNow, expires: undefined }],
  ["unreadable expiry", { ...clearNow, expires: "18:00" }],
  ["unreadable effective", { ...clearNow, effective: "13:00" }],
  ["false effective", { ...clearNow, effective: false }],
  ["future effective", { ...clearNow, effective: at("15:00") }],
  ["unreadable onset", { ...clearNow, onset: "13:00" }],
  ["future onset", { ...clearNow, onset: at("15:00") }],
  ["missing response types", { ...clearNow, response_types: undefined }],
  ["non-array response types", { ...clearNow, response_types: "AllClear" }],
  ["empty response types", { ...clearNow, response_types: [] }],
  [
    "mixed response types",
    { ...clearNow, response_types: ["AllClear", "Shelter"] },
  ],
  ["no readable title", { ...clearNow, headline: " " }],
  ["missing areas", { ...clearNow, areas: undefined }],
  ["non-array areas", { ...clearNow, areas: clearNow.areas[0] }],
  ["empty areas", { ...clearNow, areas: [] }],
  [
    "one unreadable area",
    { ...clearNow, areas: [...clearNow.areas, { area_desc: " " }] },
  ],
  ["severity not stated", block("Grey alert", undefined, "13:00", "18:00")],
  ["green in force", block("Green alert", "Minor", "13:00", "18:00")],
  ["red later", later],
]) {
  test(`All Clear block: ${name} withholds the sentence in the whole feed`, () => {
    const changedEntry = { ...clearEntry, info: [changed] };
    assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
    assert.deepEqual(guidanceFor(feed(changedEntry)), []);
    assert.deepEqual(
      guidanceFor(feed(alert({ info: [clearNow, changed] }))),
      []
    );
    assert.deepEqual(guidanceFor(feed(clearEntry, changedEntry)), []);
  });
}

for (const [name, changed] of [
  ["Exercise", alert({ status: "Exercise", info: [] })],
  ["System", alert({ status: "System", info: [] })],
  ["Test", alert({ status: "Test", info: [] })],
  ["Draft", alert({ status: "Draft", info: [] })],
  ["Cancel", alert({ msg_type: "Cancel", info: [] })],
  ["ended at the boundary", alert({ info: [ended] })],
  [
    "ended with absent effective",
    alert({ info: [{ ...ended, effective: "" }] }),
  ],
]) {
  test(`All Clear: an out-of-scope or ended entry (${name}) is ignored`, () => {
    assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
    assert.deepEqual(guidanceFor(feed(clearEntry, changed)), [dangerPassed]);
    assert.deepEqual(guidanceFor(feed(changed)), []);
  });
}

for (const [name, overrides] of [
  ["empty effective", { effective: "" }],
  ["null effective", { effective: null }],
  ["missing effective", { effective: undefined }],
  ["effective now", { effective: at("14:00") }],
  ["onset now", { onset: at("14:00") }],
  ["event supplies the title", { headline: "", event: "Clear" }],
  ["only AllClear values", { response_types: ["AllClear", "AllClear"] }],
]) {
  test(`All Clear: ${name} still allows the sentence`, () => {
    assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
    const info = [{ ...clearNow, ...overrides }];
    assert.deepEqual(guidanceFor(feed(alert({ info }))), [dangerPassed]);
  });
}

test("a second current All Clear Update in another entry keeps both sentences", () => {
  const second = alert({
    msg_type: "Update",
    info: [{ ...clearNow, areas: [{ area_desc: "South" }] }],
  });
  assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
  assert.deepEqual(guidanceFor(feed(clearEntry, second)), [
    dangerPassed,
    dangerPassed,
  ]);
});

test("an omitted part or an unreadable start withholds all clearance", () => {
  const guidanceWith = (...others) =>
    guidanceFor(feed(alert({ info: [clearNow, ...others] })));
  assert.deepEqual(guidanceFor(clearFeed), [dangerPassed]);
  assert.deepEqual(guidanceWith(ended), [dangerPassed]);
  assert.deepEqual(
    [yellow, { ...later, effective: "unreadable" }, clearLater].map((part) =>
      guidanceWith(part)
    ),
    [[], [], []]
  );
  const extraClear = { ...clearNow, areas: [{ area_desc: "South" }] };
  const body = (part) => feed(alert({ info: [clearNow, part] }));
  assert.deepEqual(guidanceFor(body(extraClear)), [dangerPassed]);
  const omitted = body({ ...extraClear, areas: [] });
  assert.equal(
    parseAlerts(omitted, known).alerts[0].otherParts,
    otherPartsLine
  );
  assert.deepEqual(guidanceFor(omitted), []);
});

const displayCases = [
  [
    "all expired at the boundary",
    known,
    [ended, clearPart("Ended clear", "09:00", "14:00")],
    [],
    [],
    "",
    calm,
    "",
  ],
  [
    "unreadable parts keep a placeholder",
    known,
    [null, 4],
    [UNNAMED_ALERT_TEXT],
    [],
    "Weather alerts",
    "See the alerts above.",
    "",
  ],
  [
    "expired red dropped beside yellow",
    known,
    [ended, yellow],
    ["Yellow now"],
    [],
    "Weather warnings in force",
    warningsAbove,
    "",
  ],
  [
    "earliest coming warning and later escalation",
    known,
    [later, soon, yellow],
    ["Yellow now", "Orange soon"],
    [],
    "Weather warnings",
    warningsAbove,
    moreSerious,
  ],
  [
    "coming only and later escalation",
    known,
    [later, soon],
    ["Orange soon"],
    [],
    "Weather warnings",
    warningsAbove,
    moreSerious,
  ],
  [
    "coming tie uses strongest",
    known,
    [soon, { ...later, effective: soon.effective }],
    ["Red later"],
    [],
    "Weather warnings",
    warningsAbove,
    otherPartsLine,
  ],
  [
    "coming clear suppressed beside an active warning",
    known,
    [clearLater, yellow],
    ["Yellow now"],
    [],
    "Weather warnings in force",
    warningsAbove,
    "",
  ],
  [
    "coming clear suppressed beside an active clear",
    known,
    [clearLater, clearNow],
    ["Clear now"],
    [],
    "Weather alerts and updates",
    updateAbove,
    "",
  ],
  [
    "only coming clear states its start",
    known,
    [clearLater],
    ["Clear later"],
    [],
    "Weather alerts and updates",
    updateAbove,
    "",
  ],
  [
    "coming warning wins over an earlier clear",
    known,
    [clearLater, soon],
    ["Orange soon"],
    [],
    "Weather warnings",
    warningsAbove,
    "",
  ],
  [
    "active clear states its area",
    known,
    [clearNow],
    ["Clear now"],
    [dangerPassed],
    "Weather alerts and updates",
    updateAbove,
    "",
  ],
  [
    "active warning before active clear",
    known,
    [clearNow, yellow],
    ["Yellow now", "Clear now"],
    [],
    "Weather warnings and updates",
    warningsAbove,
    "",
  ],
  [
    "coming warning before active clear",
    known,
    [clearNow, soon],
    ["Orange soon", "Clear now"],
    [],
    "Weather warnings and updates",
    warningsAbove,
    "",
  ],
  [
    "unknown clock displays all unique parts in severity order",
    unknown,
    [
      clearNow,
      yellow,
      later,
      ended,
      { ...yellow, language: "fr", headline: "Translation" },
    ],
    ["Red later", "Ended red", "Yellow now", "Clear now"],
    [],
    "Weather warnings and updates",
    warningsAbove,
    "",
  ],
  [
    "unknown clock displays a clear without assurance",
    unknown,
    [clearLater],
    ["Clear later"],
    [],
    "Weather alerts and updates",
    updateAbove,
    "",
  ],
  [
    "unknown clock preserves neutral times",
    unknown,
    [yellow, soon],
    ["Orange soon", "Yellow now"],
    [],
    "Weather warnings",
    warningsAbove,
    "",
  ],
  ["successful empty feed", known, false, [], [], "", calm, ""],
  [
    "same start and end cannot be active",
    known,
    [block("Zero duration", "Extreme", "14:00", "14:00"), yellow],
    ["Yellow now"],
    [],
    "Weather warnings in force",
    warningsAbove,
    "",
  ],
  [
    "end before start is not selected",
    known,
    [block("Inverted duration", "Extreme", "16:00", "15:00"), yellow],
    ["Yellow now"],
    [],
    "Weather warnings in force",
    warningsAbove,
    "",
  ],
  [
    "onset before effective uses effective start",
    known,
    [
      block("Starts at effective", "Severe", "15:00", "18:00", {
        onset: at("13:00"),
      }),
    ],
    ["Starts at effective"],
    [],
    "Weather warnings",
    warningsAbove,
    "",
  ],
  [
    "missing expiry keeps a readable active part",
    known,
    [block("Open", "Moderate", "13:00")],
    ["Open"],
    [],
    "Weather warnings in force",
    warningsAbove,
    "",
  ],
  [
    "two languages select English and suppress the translation",
    known,
    [{ ...yellow, language: "fr", headline: "French" }, yellow],
    ["Yellow now"],
    [],
    "Weather warnings in force",
    warningsAbove,
    "",
  ],
  [
    "fifty unique parts can be shown without a clock",
    unknown,
    Array.from({ length: 50 }, (_, i) => ({
      ...yellow,
      headline: `Part ${i + 1}`,
    })),
    Array.from({ length: 50 }, (_, i) => `Part ${i + 1}`),
    [],
    "Weather warnings",
    warningsAbove,
    "",
  ],
];

for (const [
  name,
  clock,
  input,
  order,
  wording,
  heading,
  line,
  other,
] of displayCases) {
  test(`display table: ${name}`, () => {
    const result = rules.parseAlerts(
      input ? feed(alert({ info: input })) : feed(),
      clock
    );
    assert.equal(result.incomplete, false);
    const parts = result.alerts.flatMap((entry) => entry.parts);
    assert.deepEqual(
      parts.map((part) => part.headline),
      order
    );
    assert.deepEqual(
      parts.map((part) => part.guidance).filter(Boolean),
      wording
    );
    assert.equal(result.alerts[0]?.otherParts ?? "", other);
    assert.deepEqual(rules.warningDisplay(result.alerts), { heading, line });
    if (Number.isNaN(clock)) {
      assert.ok(
        parts.every(
          ({ inEffect, startLabel }) => !inEffect && startLabel === "Start"
        )
      );
    }
    if (input?.[0]?.onset)
      assert.equal(parts[0].starts, "18 Oct 2026, 11:00 Grenada time");
  });
}

test("display table: separate All Clear ranks after an independent warning", () => {
  const result = rules.parseAlerts(
    feed(alert({ info: [clearNow] }), alert({ info: [yellow] })),
    known
  );
  assert.deepEqual(
    result.alerts.map(({ parts }) => parts[0].headline),
    ["Yellow now", "Clear now"]
  );
  assert.equal(result.alerts[1].parts[0].guidance, "");
  assert.equal(result.alerts[1].parts[0].areas, "North");
  assert.deepEqual(rules.warningDisplay(result.alerts), {
    heading: "Weather warnings and updates",
    line: warningsAbove,
  });
});

test("severity outranks language in force, and English wins an equal translation", () => {
  const frenchRed = {
    ...yellow,
    headline: "French red",
    severity: "Extreme",
    language: "fr",
  };
  const englishRed = { ...frenchRed, headline: "English red", language: "en" };
  const selected = (...info) =>
    parseAlerts(feed(alert({ info })), known).alerts[0];
  assert.equal(selected(yellow, frenchRed).parts[0].headline, "French red");
  const translated = selected(yellow, frenchRed, englishRed);
  assert.equal(translated.parts[0].headline, "English red");
  assert.equal(translated.otherParts, otherPartsLine);
});

test("omitted stronger parts describe a later start or an unreadable start", () => {
  const selected = (...info) =>
    parseAlerts(feed(alert({ info })), known).alerts[0];
  assert.equal(selected(yellow, soon, later).otherParts, moreSerious);
  assert.equal(
    selected(yellow, { ...later, effective: "unreadable" }).otherParts,
    "This warning has a more serious part, which may cover other areas. See the Alert hub."
  );
});

test("a later red is not more serious than a red already in force", () => {
  const redNow = { ...yellow, headline: "Red now", severity: "Extreme" };
  const yellowNext = {
    ...yellow,
    headline: "Yellow next",
    effective: at("15:00"),
  };
  const [shown] = parseAlerts(
    feed(alert({ info: [redNow, yellowNext, later] })),
    known
  ).alerts;
  assert.deepEqual(
    shown.parts.map(({ headline }) => headline),
    ["Red now", "Yellow next"]
  );
  assert.equal(shown.otherParts, otherPartsLine);
});

test("clock disagreement is measured across the feed with a one-minute allowance", () => {
  const endedAt = (milliseconds) => ({
    ...ended,
    expires: new Date(known - milliseconds).toISOString(),
  });
  const within = parseAlerts(feed(alert({ info: [endedAt(60_000)] })), known);
  assert.deepEqual(within.alerts, []);
  const invalid = parseAlerts(
    feed(
      alert({ info: [endedAt(60_001)] }),
      alert({ info: [yellow, soon, later] })
    ),
    known
  );
  assert.equal(invalid.clockUnknown, true);
  assert.deepEqual(
    invalid.alerts.flatMap(({ parts }) =>
      parts.map(({ headline }) => headline)
    ),
    ["Ended red", "Red later", "Orange soon", "Yellow now"]
  );
  const notAllEnded = parseAlerts(
    feed(alert({ info: [endedAt(60_001), yellow] })),
    known
  );
  assert.equal(notAllEnded.alerts[0].parts[0].headline, "Yellow now");
  assert.equal(notAllEnded.clockUnknown, undefined);
});
