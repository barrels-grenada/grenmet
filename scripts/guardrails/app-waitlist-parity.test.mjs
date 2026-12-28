// Parity between the shared app catalogue and the API's notify-me list (#2475).
// The API accepts a notify-me sign-up only for ids the catalogue marks "soon", so
// the Python map must hold exactly those ids with the same display names.
// An id may move from soon to live (#2495): it then leaves the soon map and joins
// LAUNCHED_APPS, which must hold its catalogue name and public URL.
// Read as text on purpose: this test needs no build and no dependency.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(`${repo}${path}`, "utf8");

const STATUS_TS = "packages/ui/src/lib/app-status.ts";
const CATALOGUE_TS = "packages/ui/src/lib/app-catalogue.ts";
const WAITLIST_PY = "apps/api/fastapi/src/app_waitlists/app_waitlist.py";

// `  id: "soon",` lines in the APP_STATUS map.
const STATUS_LINE = /^\s+"?([a-z0-9-]+)"?: "(live|soon|hidden)",$/gmu;
// `  id: {` ... `name: "..."` blocks in the catalogue DETAILS map.
const DETAILS_BLOCK = /^ {2}"?([a-z0-9-]+)"?: \{$(.*?)^ {2}\},?$/gmsu;
const NAME_FIELD = /name: "([^"]+)"/u;
// `    "id": "Name",` lines inside COMING_SOON_APP_NAMES in the Python module.
const PY_MAP_HEADER = "COMING_SOON_APP_NAMES: dict[str, str] = {";
const PY_ENTRY = /^\s+"([a-z0-9-]+)": "([^"]+)",$/gmu;
// `    "id": LaunchedApp(name="Name", url="https://..."),` inside LAUNCHED_APPS.
const PY_LAUNCHED_HEADER = "LAUNCHED_APPS: dict[str, LaunchedApp] = {";
// Written multi-line too: ruff wraps a long entry over several lines.
const PY_LAUNCHED_ENTRY =
  /^\s+"([a-z0-9-]+)": LaunchedApp\(\s*name="([^"]+)",\s*url="([^"]+)",?\s*\),/gmu;
const PY_ENTRY_LINE = /^\s+"[a-z0-9-]+": /gmu;
const URL_FIELD = /url: "([^"]+)"/u;

const parseStatuses = (text) =>
  new Map([...text.matchAll(STATUS_LINE)].map((m) => [m[1], m[2]]));

const parseNames = (text) => {
  const names = new Map();
  for (const m of text.matchAll(DETAILS_BLOCK)) {
    const name = NAME_FIELD.exec(m[2]);
    if (name) names.set(m[1], name[1]);
  }
  return names;
};

const pythonBody = (text, header) => {
  const start = text.indexOf(header);
  assert.ok(start >= 0, `${header} not found in app_waitlist.py`);
  const lineEnd = text.indexOf("\n", start);
  // An empty map is written on one line (`= {}`), so it has no closing line.
  if (text.slice(start, lineEnd).endsWith("{}")) return "";
  return text.slice(start, text.indexOf("\n}", start));
};

const parsePythonMap = (text) =>
  new Map(
    [...pythonBody(text, PY_MAP_HEADER).matchAll(PY_ENTRY)].map((m) => [
      m[1],
      m[2],
    ])
  );

const parseLaunched = (text) =>
  new Map(
    [...pythonBody(text, PY_LAUNCHED_HEADER).matchAll(PY_LAUNCHED_ENTRY)].map(
      (m) => [m[1], { name: m[2], url: m[3] }]
    )
  );

// Non-vacuous: every `LaunchedApp(` in the map body must parse to an entry, so a
// wrapped or reformatted entry cannot silently vanish from the check.
const countLaunchedCalls = (text) =>
  (pythonBody(text, PY_LAUNCHED_HEADER).match(/LaunchedApp\(/gu) ?? []).length;
const countSoonLines = (text) =>
  (pythonBody(text, PY_MAP_HEADER).match(PY_ENTRY_LINE) ?? []).length;

const parseUrls = (text) => {
  const urls = new Map();
  for (const m of text.matchAll(DETAILS_BLOCK)) {
    const url = URL_FIELD.exec(m[2]);
    if (url) urls.set(m[1], url[1]);
  }
  return urls;
};

const soonIds = () => {
  const statuses = parseStatuses(read(STATUS_TS));
  return {
    statuses,
    soon: [...statuses].filter(([, s]) => s === "soon").map(([id]) => id),
  };
};

test("the catalogue parsers see every entry", () => {
  // Guards the regexes: a silent parse failure would make the parity check vacuous.
  const { statuses, soon } = soonIds();
  const names = parseNames(read(CATALOGUE_TS));
  assert.ok(statuses.size > 30, `only ${statuses.size} statuses parsed`);
  assert.ok(soon.length > 0, "no soon ids parsed");
  for (const id of soon)
    assert.ok(names.has(id), `no catalogue name for ${id}`);
});

test("the API's notify-me ids are exactly the catalogue's soon ids", () => {
  const { soon } = soonIds();
  const apiIds = [...parsePythonMap(read(WAITLIST_PY)).keys()];
  assert.deepEqual([...apiIds].sort(), [...soon].sort());
});

test("the API's notify-me names match the catalogue's names", () => {
  const names = parseNames(read(CATALOGUE_TS));
  const api = parsePythonMap(read(WAITLIST_PY));
  for (const [id, name] of api)
    assert.equal(name, names.get(id), `name drift for ${id}`);
});

test("a launched app is live in the catalogue, with its name and URL", () => {
  const statuses = parseStatuses(read(STATUS_TS));
  const names = parseNames(read(CATALOGUE_TS));
  const urls = parseUrls(read(CATALOGUE_TS));
  const soon = parsePythonMap(read(WAITLIST_PY));
  const launched = parseLaunched(read(WAITLIST_PY));
  for (const [id, app] of launched) {
    assert.equal(statuses.get(id), "live", `${id} is launched but not live`);
    assert.ok(!soon.has(id), `${id} is both soon and launched`);
    assert.equal(app.name, names.get(id), `launched name drift for ${id}`);
    assert.equal(app.url, urls.get(id), `launched URL drift for ${id}`);
  }
});

test("the launched map parses every entry it holds", () => {
  const text = read(WAITLIST_PY);
  const launched = parseLaunched(text);
  assert.equal(countLaunchedCalls(text), launched.size);
  // The soon map must parse fully too, or the drift check above is vacuous.
  assert.equal(countSoonLines(text), parsePythonMap(text).size);
  assert.ok(parsePythonMap(text).size > 0, "no soon ids parsed");
});

test("every soon id is in the catalogue with a name and a status", () => {
  const statuses = parseStatuses(read(STATUS_TS));
  const names = parseNames(read(CATALOGUE_TS));
  for (const id of parsePythonMap(read(WAITLIST_PY)).keys()) {
    assert.equal(
      statuses.get(id),
      "soon",
      `${id} is not soon in the catalogue`
    );
    assert.ok(names.has(id), `no catalogue entry for soon id ${id}`);
  }
});

test("a wrapped launched entry parses and is counted", () => {
  // The real map is empty today, so exercise the wrapped form on a fixture.
  const fixture = [
    "LAUNCHED_APPS: dict[str, LaunchedApp] = {",
    '    "events": LaunchedApp(',
    '        name="Events",',
    '        url="https://events.barrels.gd",',
    "    ),",
    "}",
  ].join("\n");
  const launched = parseLaunched(fixture);
  assert.deepEqual(launched.get("events"), {
    name: "Events",
    url: "https://events.barrels.gd",
  });
  assert.equal(countLaunchedCalls(fixture), launched.size);
});

// ---------------------------------------------------------------------------
// One catalogue (ADR-0072 decision 4). The catalogue entry of each listed app
// carries its audiences, install kind and publisher. The registry key of an app
// that signs people in is APP_AUTH_KEYS in app-status.ts. The checks below are
// pure over text, so the fixtures can prove that each branch fails.
// ---------------------------------------------------------------------------

const REGISTRY_PY = "apps/api/fastapi/src/auth/apps.py";
const AUDIENCES = ["personal", "business", "staff"];
const INSTALLS = ["open", "pwa"];

// Self-service registry apps with no catalogue entry, on purpose. Each is a
// launcher or staff tool that the store does not list. A catalogue entry for one
// of them must remove it from this set (checked below).
export const UNLISTED_SELF_SERVICE = new Set([
  "bus",
  "carpark",
  "cms",
  "gmsdash",
  "mbia",
]);

// A listed app's registry key equals its catalogue id, except for these
// (catalogue id -> registry key). Anything else is a swapped binding.
export const AUTH_KEY_ALIASES = new Map([
  ["shop-keeper", "shopkeeper"],
  // Catalogue id kept as printix; registry key renamed in ADR-0076 (#2851).
  ["printix", "ticketing"],
]);

const ENTRY_BODY = DETAILS_BLOCK;
const AUDIENCES_FIELD = /audiences: \[([^\]]*)\]/u;
const QUOTED = /"([^"]+)"/gu;
const INSTALL_FIELD = /install: "([^"]+)"/u;
const PUBLISHER_FIELD = /publisher: "([^"]+)"/u;
const AUTH_MAP_HEADER = "export const APP_AUTH_KEYS";
const AUTH_MAP_LINE = /^\s+"?([a-z0-9-]+)"?: "([a-z-]+)",$/gmu;
const KEY_FIELD = /\bkey="([a-z-]+)"/u;
const SCOPE_FIELD = /scope="(app|staff)"/u;
const REGISTRY_SITE = /^\s+\(\n\s+"([a-z-]+)",\n\s+"[^"\n]*",/gmu;
const REGISTRY_SITE_COUNT = /^\s+\(\n\s+"[a-z-]+",\n/gmu;
const APP_DEFINITION_CALL = /AppDefinition\(/gu;
const APP_DEFINITION_SITES_CALL = /AppDefinition\(\s*key=key,/gu;

/** Audiences and install of each catalogue entry, by id. */
export function parseDetails(text) {
  const details = new Map();
  for (const m of text.matchAll(ENTRY_BODY)) {
    const body = m[2];
    const audiences = AUDIENCES_FIELD.exec(body);
    details.set(m[1], {
      audiences: audiences
        ? [...audiences[1].matchAll(QUOTED)].map((a) => a[1])
        : undefined,
      install: INSTALL_FIELD.exec(body)?.[1],
      publisher: PUBLISHER_FIELD.exec(body)?.[1],
    });
  }
  return details;
}

/** Registry key of each listed app id, from the APP_AUTH_KEYS map in app-status.ts. */
export function parseAuthKeys(text) {
  const start = text.indexOf(AUTH_MAP_HEADER);
  assert.ok(start >= 0, `${AUTH_MAP_HEADER} not found in app-status.ts`);
  const body = text.slice(start, text.indexOf("\n};", start));
  return new Map([...body.matchAll(AUTH_MAP_LINE)].map((m) => [m[1], m[2]]));
}

// Registry keys of src/auth/apps.py, with their scope ("app" or "staff").
// Keyed AppDefinition(...) constructions carry `key="..."`; the registry's
// `sites` tuple lists the rest, which are all self-service.
export function parseRegistryKeys(text) {
  const keys = new Map();
  for (const segment of text.split("AppDefinition(").slice(1)) {
    const key = KEY_FIELD.exec(segment);
    if (!key) continue;
    const scope = SCOPE_FIELD.exec(segment);
    keys.set(key[1], scope ? scope[1] : "app");
  }
  for (const m of text.matchAll(REGISTRY_SITE)) {
    keys.set(m[1], "app");
  }
  return keys;
}

/**
 * How many registrations apps.py holds, counted by its own patterns and not by
 * the parser above. A key the parser cannot read (written with spaces, say)
 * leaves the parsed size one short of this count.
 */
export function registrationCount(text) {
  const calls = (text.match(APP_DEFINITION_CALL) ?? []).length;
  const sitesCall = (text.match(APP_DEFINITION_SITES_CALL) ?? []).length;
  const sites = (text.match(REGISTRY_SITE_COUNT) ?? []).length;
  return calls - sitesCall + sites;
}

/**
 * Every mismatch between the catalogue, the registry, the notify-me map and
 * the PWA manifests. An empty list means they agree.
 */
export function parityProblems({
  statusTs,
  catalogueTs,
  registryPy,
  waitlistPy,
  hasPwaManifest,
  unlisted = UNLISTED_SELF_SERVICE,
  aliases = AUTH_KEY_ALIASES,
}) {
  const problems = [];
  const statuses = parseStatuses(statusTs);
  const authKeys = parseAuthKeys(statusTs);
  const details = parseDetails(catalogueTs);
  const registry = parseRegistryKeys(registryPy);
  const notifyIds = new Set(parsePythonMap(waitlistPy).keys());
  const expected = registrationCount(registryPy);
  if (registry.size !== expected) {
    problems.push(
      `the registry parse found ${registry.size} of ${expected} registrations`
    );
  }

  const linked = new Map(); // registry key -> catalogue id
  for (const [id, key] of authKeys) {
    if (!details.has(id)) {
      problems.push(`${id} has an authKey but no catalogue entry`);
    }
    if (!registry.has(key)) {
      problems.push(`${id} authKey "${key}" is not a registry key`);
    }
    if (linked.has(key)) {
      problems.push(`authKey "${key}" is used by ${linked.get(key)} and ${id}`);
    }
    const expectedKey = aliases.get(id) ?? id;
    if (key !== expectedKey) {
      problems.push(
        `${id} authKey "${key}" must be "${expectedKey}" (swapped binding?)`
      );
    }
    linked.set(key, id);
  }

  for (const [id, entry] of details) {
    const status = statuses.get(id);
    if (status !== "live" && status !== "soon") {
      problems.push(`${id} has a catalogue entry but is not live or soon`);
    }
    const audiences = entry.audiences ?? [];
    if (audiences.length === 0) {
      problems.push(`${id} has no audiences`);
    }
    if (audiences.some((a) => !AUDIENCES.includes(a))) {
      problems.push(`${id} audiences must be personal, business or staff`);
    }
    if (new Set(audiences).size !== audiences.length) {
      problems.push(`${id} audiences repeat an audience`);
    }
    if (!INSTALLS.includes(entry.install)) {
      problems.push(`${id} install must be open or pwa`);
    }
    if (entry.publisher !== "barrels") {
      problems.push(`${id} publisher must be barrels`);
    }
    // Staff scope and the staff audience are tied together: a staff registry
    // key gets only the staff audience, and the staff audience never sits on
    // a self-service key.
    const key = authKeys.get(id);
    const scope = key === undefined ? undefined : registry.get(key);
    if (
      scope === "staff" &&
      !(audiences.length === 1 && audiences[0] === "staff")
    ) {
      problems.push(
        `${id} signs in to a staff app and must have audiences ["staff"]`
      );
    }
    if (
      audiences.includes("staff") &&
      scope !== undefined &&
      scope !== "staff"
    ) {
      problems.push(
        `${id} has the staff audience but a self-service registry key`
      );
    }
    if (status === "live" && entry.install === "pwa" && !hasPwaManifest(id)) {
      problems.push(`${id} is a live pwa with no web manifest`);
    }
  }

  for (const [key, scope] of registry) {
    if (scope !== "app" || linked.has(key) || unlisted.has(key)) continue;
    problems.push(
      `self-service app ${key} has no catalogue entry and is not in the unlisted set`
    );
  }
  for (const key of unlisted) {
    if (!registry.has(key)) {
      problems.push(`unlisted ${key} is not a registry key`);
    }
    if (linked.has(key)) {
      problems.push(`${key} is unlisted but has a catalogue entry`);
    }
    if (details.has(key)) {
      problems.push(`unlisted ${key} has catalogue details`);
    }
  }
  for (const [id, status] of statuses) {
    if (status === "soon" && !notifyIds.has(id)) {
      problems.push(`${id} is coming soon but has no notify list`);
    }
  }
  return problems;
}

const realSources = () => ({
  statusTs: read(STATUS_TS),
  catalogueTs: read(CATALOGUE_TS),
  registryPy: read(REGISTRY_PY),
  waitlistPy: read(WAITLIST_PY),
});
const realManifest = (id) =>
  existsSync(`${repo}apps/pwa/${id}/public/manifest.webmanifest`);
const realParity = () =>
  parityProblems({ ...realSources(), hasPwaManifest: realManifest });

// Each fixture edits one copy of the real sources. The edit must apply, or the
// fixture would pass for the wrong reason.
function editText(text, pattern, replacement) {
  assert.ok(pattern.test(text), `fixture pattern ${pattern} not found`);
  return text.replace(pattern, replacement);
}
function editEntry(text, id, from, to) {
  const start = text.search(new RegExp(`^  "?${id}"?: \\{$`, "mu"));
  assert.ok(start >= 0, `no catalogue entry ${id}`);
  const end = text.indexOf("\n  },", start);
  const block = text.slice(start, end);
  assert.ok(block.includes(from), `"${from}" not in the ${id} entry`);
  return text.slice(0, start) + block.replace(from, to) + text.slice(end);
}

const STATUS_EVENTS_LIVE = /^(\s+events): "live",$/mu;
const MAP_DOCS = /^(\s+docs): "docs",$/mu;
const MAP_EVENTS = /^(\s+events): "events",$/mu;
const MAP_BOOKINGS = /^(\s+bookings): "bookings",$/mu;
const MAP_HR = /^(\s+hr): "hr",$/mu;
const CATALOGUE_DOCS = /^ {2}docs: \{$/mu;
const REGISTRY_HR = /key="hr",/u;
const STATUS_DOCS_LINE = /^\s+docs: "docs",\n/mu;
const WAITLIST_HR = /^\s+"hr": "HR",\n/mu;
const PRINTIX_NO_MANIFEST = /printix is a live pwa with no web manifest/u;
const EVENTS_UNLISTED = /events is unlisted but has a catalogue entry/u;

const FIXTURES = [
  {
    name: "an entry that is neither live nor soon",
    edit: (s) => ({
      ...s,
      statusTs: editText(s.statusTs, STATUS_EVENTS_LIVE, '$1: "hidden",'),
    }),
    expect: /events has a catalogue entry but is not live or soon/u,
  },
  {
    name: "empty audiences",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(
        s.catalogueTs,
        "events",
        'audiences: ["personal", "business"]',
        "audiences: []"
      ),
    }),
    expect: /events has no audiences/u,
  },
  {
    name: "an invalid audience",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(s.catalogueTs, "events", '"personal"', '"guest"'),
    }),
    expect: /events audiences must be personal, business or staff/u,
  },
  {
    name: "a duplicate audience",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(
        s.catalogueTs,
        "events",
        '"business"]',
        '"personal"]'
      ),
    }),
    expect: /events audiences repeat an audience/u,
  },
  {
    name: "a bad install value",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(
        s.catalogueTs,
        "events",
        'install: "open"',
        'install: "web"'
      ),
    }),
    expect: /events install must be open or pwa/u,
  },
  {
    name: "a wrong publisher",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(
        s.catalogueTs,
        "events",
        'publisher: "barrels"',
        'publisher: "partner"'
      ),
    }),
    expect: /events publisher must be barrels/u,
  },
  {
    name: "a duplicate authKey",
    edit: (s) => ({
      ...s,
      statusTs: editText(s.statusTs, MAP_DOCS, '$1: "account",'),
    }),
    expect: /authKey "account" is used by account and docs/u,
  },
  {
    name: "a staff registry key with a non-staff audience",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(
        s.catalogueTs,
        "hr",
        'audiences: ["staff"]',
        'audiences: ["business"]'
      ),
    }),
    expect: /hr signs in to a staff app and must have audiences \["staff"\]/u,
  },
  {
    name: "the staff audience on a self-service key",
    edit: (s) => ({
      ...s,
      catalogueTs: editEntry(
        s.catalogueTs,
        "account",
        'audiences: ["personal", "business"]',
        'audiences: ["personal", "business", "staff"]'
      ),
    }),
    expect: /account has the staff audience but a self-service registry key/u,
  },
  {
    name: "an authKey that is not a registry key",
    edit: (s) => ({
      ...s,
      statusTs: editText(s.statusTs, MAP_EVENTS, '$1: "events-typo",'),
    }),
    expect: /events authKey "events-typo" is not a registry key/u,
  },
  {
    name: "two apps with swapped authKeys",
    edit: (s) => ({
      ...s,
      statusTs: editText(
        editText(s.statusTs, MAP_BOOKINGS, '$1: "docs",'),
        MAP_DOCS,
        '$1: "bookings",'
      ),
    }),
    expect: /bookings authKey "docs" must be "bookings"/u,
  },
  {
    name: "an app bound to another app's registry key",
    edit: (s) => ({
      ...s,
      statusTs: editText(s.statusTs, MAP_HR, '$1: "gaa-admin",'),
    }),
    expect: /hr authKey "gaa-admin" must be "hr"/u,
  },
  {
    name: "an unlisted app given catalogue details without an authKey",
    edit: (s) => ({
      ...s,
      catalogueTs: editText(s.catalogueTs, CATALOGUE_DOCS, "  mbia: {"),
    }),
    expect: /unlisted mbia has catalogue details/u,
  },
  {
    name: "a registration the parser cannot read",
    edit: (s) => ({
      ...s,
      registryPy: editText(s.registryPy, REGISTRY_HR, 'key = "hr",'),
    }),
    expect: /the registry parse found \d+ of \d+ registrations/u,
  },
  {
    name: "a self-service registry app with no catalogue entry",
    edit: (s) => ({
      ...s,
      statusTs: editText(s.statusTs, STATUS_DOCS_LINE, ""),
    }),
    expect: /self-service app docs has no catalogue entry/u,
  },
  {
    name: "a coming-soon app with no notify list",
    edit: (s) => ({
      ...s,
      waitlistPy: editText(s.waitlistPy, WAITLIST_HR, ""),
    }),
    expect: /hr is coming soon but has no notify list/u,
  },
];

test("the registry parser sees every self-service and staff app", () => {
  const keys = parseRegistryKeys(read(REGISTRY_PY));
  assert.ok(keys.size >= 14, `only ${keys.size} registry keys parsed`);
  assert.equal(keys.get("events"), "app");
  assert.equal(keys.get("gaa-admin"), "staff");
  assert.equal(keys.get("shopkeeper"), "app");
  assert.equal(keys.get("mbia"), "app");
  assert.equal(keys.size, registrationCount(read(REGISTRY_PY)));
});

test("the authKey map parses and names only listed apps", () => {
  const keys = parseAuthKeys(read(STATUS_TS));
  assert.ok(keys.size >= 9, `only ${keys.size} authKeys parsed`);
  assert.equal(keys.get("shop-keeper"), "shopkeeper");
  const statuses = parseStatuses(read(STATUS_TS));
  for (const id of keys.keys()) {
    assert.ok(
      statuses.get(id) === "live" || statuses.get(id) === "soon",
      `${id} has an authKey but is not listed`
    );
  }
});

test("the catalogue fields parse on every entry", () => {
  const details = parseDetails(read(CATALOGUE_TS));
  assert.ok(details.size > 30, `only ${details.size} entries parsed`);
  for (const [id, entry] of details) {
    assert.ok(entry.audiences, `${id} has no audiences`);
    assert.ok(entry.install, `${id} has no install`);
    assert.ok(entry.publisher, `${id} has no publisher`);
  }
});

test("the real tree has no catalogue, registry or notify-me mismatch", () => {
  assert.deepEqual(realParity(), []);
});

for (const fixture of FIXTURES) {
  test(`fixture: ${fixture.name} fails the parity check`, () => {
    const problems = parityProblems({
      ...fixture.edit(realSources()),
      hasPwaManifest: realManifest,
    });
    assert.ok(
      problems.some((p) => fixture.expect.test(p)),
      `expected ${fixture.expect} in ${JSON.stringify(problems)}`
    );
  });
}

test("fixture: a live pwa with no web manifest fails the parity check", () => {
  const problems = parityProblems({
    ...realSources(),
    hasPwaManifest: () => false,
  });
  assert.ok(problems.some((p) => PRINTIX_NO_MANIFEST.test(p)));
});

test("fixture: an unlisted self-service app that gains a catalogue entry fails", () => {
  const problems = parityProblems({
    ...realSources(),
    hasPwaManifest: realManifest,
    unlisted: new Set(["cms", "gmsdash", "mbia", "events"]),
  });
  assert.ok(problems.some((p) => EVENTS_UNLISTED.test(p)));
});
