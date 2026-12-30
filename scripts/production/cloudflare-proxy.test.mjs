// Cloudflare proxy tooling (docs/operations/cloudflare-proxy.md): the vendored
// range list, the origin firewall plan and the cache rules. No network, no
// Cloudflare or DigitalOcean account: the scripts run offline here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withStagingAddresses } from "../../packages/ui/src/lib/staging-address.ts";

const RANGES = "infra/cloudflare/ip-ranges.txt";
const FIREWALL = "scripts/production/cloudflare-origin-firewall.py";
const CACHE = "scripts/production/cloudflare-cache-rules.py";
const REDIRECT = "scripts/production/cloudflare-redirect-rules.py";
const CIDR_LINE = /^[0-9a-f:.]+\/\d+$/u;
const SOURCES_LINE =
  "# Sources: https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6";
const OVERSIZED = /^refused .*more than 16384 bytes/u;
const FETCHED_LINE = /^# Fetched: \d{4}-\d{2}-\d{2}$/mu;
const UNTOUCHED_PORT = /ports:(22|5432)\b/u;
const ROUTER_HOST = /Host\(`([a-z0-9-]+)\.\$\{BASE_DOMAIN\}`\)/gu;
const COOKIE_DEFAULT = /_SESSION_COOKIE_NAME:[\s\S]*?\.default\(\s*"([^"]+)"/gu;

function python(args, options = {}) {
  return spawnSync("python3", args, { encoding: "utf8", ...options });
}

// parse() from cloudflare_ranges.py on arbitrary text: [ok, value-or-message].
function parse(text) {
  const result = python(
    [
      "-c",
      "import json, sys; sys.path.insert(0, 'scripts/production'); import cloudflare_ranges as c\ntry: print(json.dumps([True, [str(n) for n in c.parse(sys.stdin.read())]]))\nexcept ValueError as e: print(json.dumps([False, str(e)]))",
    ],
    { input: text }
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const vendored = readFileSync(RANGES, "utf8")
  .split("\n")
  .filter((line) => CIDR_LINE.test(line));

test("the vendored list parses, covers both families and names its source", () => {
  const [ok, ranges] = parse(readFileSync(RANGES, "utf8"));
  assert.ok(ok, ranges);
  assert.deepEqual(ranges, vendored);
  assert.ok(
    ranges.some((range) => !range.includes(":")),
    "IPv4"
  );
  assert.ok(
    ranges.some((range) => range.includes(":")),
    "IPv6"
  );
  const text = readFileSync(RANGES, "utf8");
  // The exact header line, so the sources cannot drift to another host.
  assert.ok(text.split("\n").includes(SOURCES_LINE), "names both sources");
  assert.match(text, FETCHED_LINE);
});

test("range parsing refuses entries that would trust too much", () => {
  const v6 = "2606:4700::/32";
  for (const [bad, reason] of [
    [`0.0.0.0/0\n${v6}`, "broader"],
    [`104.0.0.0/8\n${v6}`, "broader"],
    [`104.16.0.0/12\n${v6}`, "broader than /13"],
    ["104.16.0.0/13\n2a06:98c0::/28", "broader than /29"],
    [`10.1.0.0/16\n${v6}`, "public"],
    [`192.168.1.0/24\n${v6}`, "public"],
    [`104.16.0.1/13\n${v6}`, "CIDR"],
    [`not-a-range\n${v6}`, "CIDR"],
    ["104.16.0.0/13", "IPv6"],
    [v6, "IPv4"],
  ]) {
    const [ok, message] = parse(bad);
    assert.equal(ok, false, bad);
    assert.ok(message.includes(reason), `${bad}: ${message}`);
  }
  const [ok, ranges] = parse(
    `# comment\n\n104.16.0.0/13\n${v6}\n104.16.0.0/13\n`
  );
  assert.ok(ok);
  assert.deepEqual(ranges, ["104.16.0.0/13", v6]);
});

test("fetching refuses an oversized answer instead of parsing it", () => {
  const result = python([
    "-c",
    [
      "import sys; sys.path.insert(0, 'scripts/production'); import cloudflare_ranges as c",
      "class Answer:",
      "    def __init__(self, body): self.body = body",
      "    def __enter__(self): return self",
      "    def __exit__(self, *args): return False",
      "    def read(self, size=-1): return self.body[:size] if size >= 0 else self.body",
      "def opener(body): return lambda request, timeout: Answer(body)",
      "ok = c.fetch(opener(b'104.16.0.0/13\\n2606:4700::/32\\n'))",
      "print(len(ok))",
      "try: c.fetch(opener(b'104.16.0.0/13\\n' * 5000))",
      "except ValueError as e: print('refused', e)",
    ].join("\n"),
  ]);
  assert.equal(result.status, 0, result.stderr);
  const [count, refused] = result.stdout.trim().split("\n");
  // Both sources answer the same body here, so duplicates collapse to two ranges.
  assert.equal(count, "2");
  assert.match(refused, OVERSIZED);
});

// ── Origin firewall ──────────────────────────────────────────────────────────

const SSH = {
  protocol: "tcp",
  ports: "22",
  sources: { addresses: ["192.0.2.10/32"] },
};
const DATABASE = {
  protocol: "tcp",
  ports: "5432",
  sources: { tags: ["weather-staging"] },
};
const ICMP = {
  protocol: "icmp",
  sources: { addresses: ["0.0.0.0/0", "::/0"] },
};
const open = (port) => ({
  protocol: "tcp",
  ports: port,
  sources: { addresses: ["0.0.0.0/0", "::/0"] },
});
const cloudflareOnly = (port) => ({
  protocol: "tcp",
  ports: port,
  sources: { addresses: vendored },
});

function firewall(inbound, extra = []) {
  const directory = mkdtempSync(join(tmpdir(), "cf-firewall-"));
  try {
    const listing = join(directory, "firewalls.json");
    writeFileSync(
      listing,
      JSON.stringify([
        {
          id: "fw-1",
          name: "core-staging",
          droplet_ids: [1],
          inbound_rules: inbound,
        },
        {
          id: "fw-2",
          name: "core-production",
          droplet_ids: [2],
          inbound_rules: [],
        },
      ])
    );
    return python([
      FIREWALL,
      "--firewall",
      "core-staging",
      "--current-json",
      listing,
      ...extra,
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the firewall refuses --restore-open on staging without the explicit override", () => {
  const refused = firewall(
    [SSH, cloudflareOnly("80"), cloudflareOnly("443")],
    ["--restore-open"]
  );
  assert.notEqual(refused.status, 0);
  assert.ok(refused.stderr.includes("--i-understand-staging-is-ungated"));
  assert.equal(refused.stdout.includes("add "), false);
});

const lines = (output, verb) =>
  output.split("\n").filter((line) => line.trim().startsWith(`${verb} `));

test("the firewall plan narrows 80/443 to Cloudflare and leaves every other rule alone", () => {
  const result = firewall([SSH, open("80"), open("443"), DATABASE, ICMP]);
  assert.equal(result.status, 0, result.stderr);
  const added = lines(result.stdout, "add");
  const removed = lines(result.stdout, "remove");
  assert.equal(added.length, 2);
  assert.equal(removed.length, 2);
  for (const port of ["80", "443"]) {
    const add = added.find((line) => line.includes(`ports:${port},`));
    assert.ok(add, `adds ${port}`);
    for (const range of vendored) assert.ok(add.includes(`address:${range}`));
    assert.equal(add.includes("0.0.0.0/0"), false);
    assert.ok(
      removed.some((line) =>
        line.includes(`ports:${port},address:0.0.0.0/0,address:::/0`)
      )
    );
  }
  for (const line of [...added, ...removed])
    assert.equal(
      UNTOUCHED_PORT.test(line) || line.includes("icmp"),
      false,
      line
    );
  assert.ok(
    result.stdout.includes(
      "kept as is: protocol:tcp,ports:22,address:192.0.2.10/32"
    )
  );
  assert.ok(result.stdout.includes("Dry run: nothing changed"));
  // Added before removed: the ports never close during the change.
  assert.ok(
    result.stdout.indexOf("  add ") < result.stdout.indexOf("  remove ")
  );
});

test("the firewall plan is a no-op once applied, and rollback reopens to everyone", () => {
  const applied = firewall([SSH, cloudflareOnly("80"), cloudflareOnly("443")]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.ok(applied.stdout.includes("No change"));

  const rollback = firewall(
    [SSH, cloudflareOnly("80"), cloudflareOnly("443")],
    ["--restore-open", "--i-understand-staging-is-ungated"]
  );
  assert.equal(rollback.status, 0, rollback.stderr);
  const added = lines(rollback.stdout, "add");
  assert.deepEqual(
    added.map((line) => line.trim()),
    [
      "add    protocol:tcp,ports:80,address:0.0.0.0/0,address:::/0",
      "add    protocol:tcp,ports:443,address:0.0.0.0/0,address:::/0",
    ]
  );
  assert.equal(lines(rollback.stdout, "remove").length, 2);
});

test("the firewall script refuses wide port ranges, unknown firewalls and offline apply", () => {
  const wide = firewall([
    SSH,
    {
      protocol: "tcp",
      ports: "1-65535",
      sources: { addresses: ["0.0.0.0/0"] },
    },
  ]);
  assert.notEqual(wide.status, 0);
  assert.ok(wide.stderr.includes("split it"));

  const all = firewall([
    { protocol: "tcp", ports: "0", sources: { addresses: ["0.0.0.0/0"] } },
  ]);
  assert.notEqual(all.status, 0);

  const offlineApply = firewall([SSH, open("80"), open("443")], ["--apply"]);
  assert.notEqual(offlineApply.status, 0);
  assert.ok(offlineApply.stderr.includes("--apply needs the live firewall"));

  const directory = mkdtempSync(join(tmpdir(), "cf-firewall-"));
  try {
    const listing = join(directory, "firewalls.json");
    writeFileSync(listing, "[]");
    const missing = python([
      FIREWALL,
      "--firewall",
      "core-staging",
      "--current-json",
      listing,
    ]);
    assert.notEqual(missing.status, 0);
    assert.ok(missing.stderr.includes("found 0"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the firewall script warns when the firewall has no SSH rule", () => {
  const result = firewall([open("80"), open("443")]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("WARNING: no inbound SSH (22) rule"));
});

// ── Cache rules ──────────────────────────────────────────────────────────────

function cacheRules(environment) {
  const result = python([CACHE, "--environment", environment, "--print"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function classes() {
  const result = python([
    "-c",
    "import importlib.util, json, sys; s = importlib.util.spec_from_file_location('c', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps([m.PUBLIC_HOSTS, m.PRIVATE_HOSTS, m.SESSION_COOKIE_MARKERS]))",
    CACHE,
  ]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("every routed host is classified exactly once as public or private", () => {
  const [publicHosts, privateHosts] = classes();
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const routed = new Set(
    [...compose.matchAll(ROUTER_HOST)].map((match) => match[1])
  );
  assert.ok(routed.size >= 14, `found ${routed.size} routers`);
  for (const host of routed) {
    const count = [publicHosts, privateHosts].filter((list) =>
      list.includes(host)
    ).length;
    assert.equal(count, 1, `${host} must be in exactly one host list`);
  }
  for (const host of ["api", "auth", "admin", "gms", "cms"])
    assert.ok(privateHosts.includes(host), `${host} is never cached`);
});

test("every app's session cookie default carries a marker the bypass rule matches", () => {
  const [, , markers] = classes();
  const names = [];
  for (const app of readdirSync("apps/web")) {
    for (const file of [
      `apps/web/${app}/src/lib/env.ts`,
      `apps/web/${app}/src/env.ts`,
    ]) {
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const match of text.matchAll(COOKIE_DEFAULT)) names.push(match[1]);
    }
  }
  assert.ok(names.length >= 10, `found ${names.length} cookie names`);
  for (const name of [...names, "payload-token"])
    assert.ok(
      markers.some((marker) => name.includes(marker)),
      `${name} would be cached`
    );
});

test("cache rules: default no-cache, then static assets on public hosts, then the bypass wins, then the storm exception", () => {
  for (const [environment, domain] of [
    ["staging", "staging.barrels.gd"],
    ["production", "barrels.gd"],
  ]) {
    const rules = cacheRules(environment);
    assert.deepEqual(
      rules.map((rule) => rule.ref),
      [
        `grenmet-${environment}-default-no-cache`,
        `grenmet-${environment}-static-assets`,
        `grenmet-${environment}-service-worker`,
        `grenmet-${environment}-never-cache-private`,
        `grenmet-${environment}-storm-feeds`,
      ]
    );
    const [first, staticRule, , bypass] = rules;
    assert.equal(first.action_parameters.cache, false);
    assert.equal(bypass.action_parameters.cache, false);
    assert.equal(staticRule.action_parameters.cache, true);
    // Only what the origin marks cacheable: no Cache-Control means no cache.
    assert.equal(
      staticRule.action_parameters.edge_ttl.mode,
      "bypass_by_default"
    );
    assert.equal(
      staticRule.action_parameters.browser_ttl.mode,
      "bypass_by_default"
    );
    assert.equal(
      staticRule.action_parameters.cache_key.cache_deception_armor,
      true
    );
    assert.ok(
      staticRule.expression.includes(
        'starts_with(http.request.uri.path, "/_next/static/")'
      )
    );
    for (const document of ["pdf", "csv", "xlsx", "json", "html"])
      assert.equal(
        staticRule.expression.includes(`"${document}"`),
        false,
        document
      );
    for (const host of ["api", "auth", "admin", "gms", "cms"]) {
      assert.equal(
        staticRule.expression.includes(`"${host}.${domain}"`),
        false
      );
      assert.ok(bypass.expression.includes(`"${host}.${domain}"`));
    }
    assert.ok(bypass.expression.includes('http.cookie contains "_session"'));
    assert.ok(
      bypass.expression.includes('http.cookie contains "payload-token"')
    );
    assert.ok(
      bypass.expression.includes('starts_with(http.request.uri.path, "/api/")')
    );
    // The CAP warning desk shares cap.* with the public pages (ADR-0054).
    for (const path of ["/desk", "/auth/"])
      assert.ok(
        bypass.expression.includes(
          `starts_with(http.request.uri.path, "${path}")`
        )
      );
    // Rules stay inside their own environment's hostnames.
    if (environment === "production")
      for (const rule of rules)
        assert.equal(rule.expression.includes("staging."), false);
  }
  // Both environments share the barrels.gd zone: 10 of the free plan's 10 rules.
  assert.ok(
    cacheRules("staging").length + cacheRules("production").length <= 10
  );
});

// Owner decision 2026-11-15: public, same-for-everyone storm feeds for about a
// minute; never signed-in, personal or data-changing requests.
const STORM_EXPRESSION = (domain) =>
  '(http.request.method eq "GET") and (' +
  `(http.host eq "weather.${domain}" and (` +
  'http.request.uri.path eq "/api/alerts/rss" or ' +
  'http.request.uri.path eq "/api/alerts/geojson" or ' +
  'starts_with(http.request.uri.path, "/api/satellite/"))) or ' +
  `(http.host eq "api.${domain}" and (` +
  'http.request.uri.path eq "/api/v1/flights/board" or ' +
  'starts_with(http.request.uri.path, "/api/cap/") or ' +
  'starts_with(http.request.uri.path, "/api/v1/wxwatch/public/")))) and not (' +
  'http.cookie contains "_session" or http.cookie contains "payload-token" or ' +
  'any(lower(http.request.headers.names[*])[*] == "authorization") or ' +
  '(any(lower(http.request.headers.names[*])[*] == "origin") and not http.request.uri.path eq "/api/v1/flights/board") or ' +
  'any(lower(http.request.headers.names[*])[*] == "rsc") or ' +
  'any(lower(http.request.headers.names[*])[*] == "next-router-prefetch") or ' +
  'any(lower(http.request.headers.names[*])[*] == "next-router-state-tree"))';

test("storm exception: exactly the public feeds, signed-out GETs only, origin decides the minute", () => {
  for (const [environment, domain] of [
    ["staging", "staging.barrels.gd"],
    ["production", "barrels.gd"],
  ]) {
    const rules = cacheRules(environment);
    const storm = rules.at(-1);
    assert.equal(storm.ref, `grenmet-${environment}-storm-feeds`);
    // Last, so it is the only thing that re-enables caching after the bypass.
    assert.equal(
      rules.findIndex((rule) => rule.ref.endsWith("-never-cache-private")),
      rules.length - 2
    );
    assert.equal(storm.expression, STORM_EXPRESSION(domain));
    assert.deepEqual(storm.action_parameters, {
      cache: true,
      // The origin's s-maxage (60 s) is the edge time; no Cache-Control, no cache.
      edge_ttl: { mode: "bypass_by_default" },
      browser_ttl: { mode: "bypass_by_default" },
      // Origin is only ever stored for the flight board (see its own test).
    });
    // The push sign-up (GET returns a key, POST/DELETE change data), sign-up
    // forms and staff CAP routes stay out.
    // HTML pages are never cached by this rule (RSC and HTML share a URL).
    assert.equal(storm.expression.includes('"/alerts"'), false);
    assert.equal(storm.expression.includes('"/alerts/"'), false);
    for (const path of [
      "/api/alerts/push",
      "/api/alerts/subscribe",
      "/api/v1/cap/",
      "/api/newsletter",
    ])
      assert.equal(storm.expression.includes(`"${path}`), false, path);
    for (const host of ["auth", "admin", "gms", "cms", "account", "cap"])
      assert.equal(
        storm.expression.includes(`"${host}.${domain}"`),
        false,
        host
      );
  }
});

test("the cache-rule plan names the storm exception and writes nothing", () => {
  const result = python(
    [
      "-c",
      [
        "import importlib.util, sys",
        "s = importlib.util.spec_from_file_location('c', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m)",
        "calls = []",
        "def fake(method, path, token, body=None):",
        "    calls.append(method)",
        "    return {'result': {'rules': []}}",
        "m._rules.call = fake",
        "code = m.main(['--environment', 'production'])",
        "print('CALLS', ','.join(calls))",
        "sys.exit(code)",
      ].join("\n"),
      CACHE,
    ],
    {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_API_TOKEN: "test-token",
        CLOUDFLARE_ZONE_ID: "0".repeat(32),
      },
    }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("add     grenmet-production-storm-feeds"));
  assert.ok(result.stdout.includes("Dry run: nothing changed."));
  // Plan mode reads the zone and never writes it.
  assert.ok(result.stdout.includes("CALLS GET\n"));
});

test("the cache-rule script needs the token and zone from the environment and never echoes them", () => {
  const env = {
    PATH: process.env.PATH,
    CLOUDFLARE_API_TOKEN: "DO-NOT-ECHO-token",
    CLOUDFLARE_ZONE_ID: "not-a-zone",
  };
  const result = python([CACHE, "--environment", "staging"], { env });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("CLOUDFLARE_ZONE_ID"));
  assert.equal(
    `${result.stdout}${result.stderr}`.includes("DO-NOT-ECHO"),
    false
  );
  const missing = python([CACHE, "--environment", "staging"], {
    env: { PATH: process.env.PATH },
  });
  assert.notEqual(missing.status, 0);
});

// ── Origin secret header (Transform Rule) ─────────────────────────────────────

const HEADER_SCRIPT = "scripts/production/cloudflare-origin-header.py";

function moduleValues(path, names) {
  const result = python([
    "-c",
    `import importlib.util, json, sys; s = importlib.util.spec_from_file_location('m', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps([getattr(m, n) if not hasattr(getattr(m, n), 'pattern') else getattr(m, n).pattern for n in sys.argv[2:]]))`,
    path,
    ...names,
  ]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("the origin header rule sets the secret on every host of its environment, masked when printed", () => {
  for (const [environment, domain] of [
    ["staging", "staging.barrels.gd"],
    ["production", "barrels.gd"],
  ]) {
    const result = python([
      HEADER_SCRIPT,
      "--environment",
      environment,
      "--print",
    ]);
    assert.equal(result.status, 0, result.stderr);
    const [rule, ...others] = JSON.parse(result.stdout);
    assert.deepEqual(others, []);
    assert.equal(rule.ref, `grenmet-${environment}-origin-secret`);
    assert.equal(rule.action, "rewrite");
    assert.deepEqual(rule.action_parameters.headers, {
      "X-Barrels-Origin": {
        operation: "set",
        value: "<CLOUDFLARE_ORIGIN_SECRET>",
      },
    });
    for (const host of [...classes()[0], ...classes()[1]])
      assert.ok(rule.expression.includes(`"${host}.${domain}"`), host);
    if (environment === "production")
      assert.equal(rule.expression.includes("staging."), false);
  }
});

test("the origin header name and secret format match Traefik's gate and its strip middleware", () => {
  const [scriptHeader, scriptPattern] = moduleValues(HEADER_SCRIPT, [
    "ORIGIN_HEADER",
    "ORIGIN_SECRET",
  ]);
  const [renderHeader, renderPattern] = moduleValues(
    "scripts/production/render-env.py",
    ["ORIGIN_HEADER", "ORIGIN_SECRET"]
  );
  assert.equal(scriptHeader, renderHeader);
  assert.equal(scriptPattern, renderPattern);
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  assert.ok(
    compose.includes(`.headers.customrequestheaders.${renderHeader}="`)
  );
});

test("the origin header script refuses a missing or malformed secret without echoing it", () => {
  for (const secret of [
    "",
    "short-DO-NOT-ECHO",
    `${"a".repeat(40)} DO-NOT-ECHO`,
  ]) {
    const result = python([HEADER_SCRIPT, "--environment", "staging"], {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_ORIGIN_SECRET: secret,
        CLOUDFLARE_API_TOKEN: "DO-NOT-ECHO-token",
        CLOUDFLARE_ZONE_ID: "0".repeat(32),
      },
    });
    assert.notEqual(result.status, 0, secret);
    assert.ok(result.stderr.includes("CLOUDFLARE_ORIGIN_SECRET"));
    assert.equal(
      `${result.stdout}${result.stderr}`.includes("DO-NOT-ECHO"),
      false
    );
  }
});

test("the origin header rule also covers router aliases such as api.weather.gd", () => {
  const run = (extra) =>
    python([HEADER_SCRIPT, "--environment", "production", "--print"], {
      env: { PATH: process.env.PATH, CLOUDFLARE_EXTRA_HOSTS: extra },
    });
  const withAlias = run("api.weather.gd, API.Weather.gd");
  assert.equal(withAlias.status, 0, withAlias.stderr);
  const [rule] = JSON.parse(withAlias.stdout);
  assert.equal(
    rule.expression.split('"api.weather.gd"').length,
    2,
    "listed once"
  );
  assert.ok(rule.expression.includes('"api.barrels.gd"'));
  const bad = run("not a host");
  assert.notEqual(bad.status, 0);
  // Aliases in *_EXTRA_HOSTS_RULE (env file) are read the same way.
  const parsed = python([
    "-c",
    "import importlib.util, json, sys; s = importlib.util.spec_from_file_location('m', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps(m.EXTRA_HOST.findall(' || Host(`api.weather.gd`) || Host(`weather.gd`)')))",
    HEADER_SCRIPT,
  ]);
  assert.deepEqual(JSON.parse(parsed.stdout), ["api.weather.gd", "weather.gd"]);
});

// ── Redirect rules and /sw.js, kept in the repository (#2941) ──────────────────

const PRODUCTION_ALLOWLIST = [
  "www",
  "auth",
  "account",
  "admin",
  "api",
  "bookings",
  "events",
  "signal",
  "elections",
  "commit",
  "scan",
  "gms",
  "weather",
  "cap",
  "gmsdash",
  "gmspro",
  "cms",
  "docs",
  "mbia",
  "babydoll",
  "adminer",
  "shop",
  "bus",
  "mail",
  "shopkeeper",
  "salesbus",
  "janitor",
  "games",
  "gaa",
  "hr",
  "ops",
  "learn",
  "park",
];
const STAGING_ALLOWLIST = [
  "auth",
  "account",
  "admin",
  "api",
  "bookings",
  "events",
  "signal",
  "gms",
  "weather",
  "cap",
  "gmsdash",
  "gmspro",
  "cms",
  "docs",
  "mbia",
  "scan",
  "adminer",
  "shop",
  "bus",
  "mail",
  "shopkeeper",
  "salesbus",
  "janitor",
  "park",
  "games",
  "learn",
  "gaa",
  "surface",
  "wis2box",
  "barrels",
  "commit",
  "elections",
  "babydoll",
  "hr",
  "ops",
  "bishop",
];
// The sites that use the link rule, and the shared lists they read.
const LINK_RULE_SOURCES = [
  "packages/ui/src",
  "apps/web/account/src",
  "apps/web/babydoll",
  "apps/web/barrels",
  "apps/web/gaa",
  "apps/web/gaa-admin/src/components/docs",
  ":!*.md",
  ":!*.test.*",
];
const HOST_IN_BRACES = /"([a-z0-9.-]+)"/gu;
const NO_WRITE = "CALLS \n";

function redirectRules() {
  const result = python([REDIRECT, "--print"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function withLive(rules, run) {
  const directory = mkdtempSync(join(tmpdir(), "cf-live-"));
  try {
    const file = join(directory, "zone.json");
    writeFileSync(file, JSON.stringify({ result: { rules } }));
    return run(file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("redirect rules: babydoll, then www, then the unknown-hosts catch-all, in that order", () => {
  const rules = redirectRules();
  assert.deepEqual(
    rules.map((rule) => [
      rule.ref,
      rule.action,
      rule.action_parameters.from_value.status_code,
    ]),
    [
      ["grenmet-zone-babydoll", "redirect", 301],
      ["grenmet-zone-www-to-root", "redirect", 301],
      ["grenmet-zone-unknown-hosts", "redirect", 302],
    ]
  );
  const [babydoll, www, unknown] = rules;
  assert.equal(babydoll.expression, '(http.host eq "babydoll.barrels.gd")');
  assert.equal(
    babydoll.action_parameters.from_value.target_url.expression,
    'concat("https://babydollbeautybar.com", http.request.uri.path)'
  );
  assert.equal(
    babydoll.action_parameters.from_value.preserve_query_string,
    true
  );
  assert.equal(www.expression, '(http.host eq "www.barrels.gd")');
  assert.equal(
    unknown.action_parameters.from_value.target_url.value,
    "https://barrels.gd/"
  );
  assert.equal(
    unknown.action_parameters.from_value.preserve_query_string,
    false
  );
  assert.ok(
    unknown.expression.startsWith('(ends_with(http.host, ".barrels.gd")')
  );
  assert.ok(
    unknown.expression.includes(
      'and not starts_with(http.request.uri.path, "/.well-known/")'
    )
  );
});

test("the unknown-hosts allowlist is generated from the one host list: 33 production, 36 staging, janitor, games, gaa, babydoll, hr, ops, learn and park on both", () => {
  const unknown = redirectRules()[2].expression;
  const inBraces = unknown.slice(unknown.indexOf("not http.host in {"));
  const hosts = [...inBraces.matchAll(HOST_IN_BRACES)].map((match) => match[1]);
  const expected = [
    ...PRODUCTION_ALLOWLIST.map((name) => `${name}.barrels.gd`),
    ...STAGING_ALLOWLIST.map((name) => `${name}.staging.barrels.gd`),
  ];
  assert.deepEqual([...hosts].sort(), [...expected].sort());
  assert.equal(new Set(hosts).size, 69);
  assert.ok(hosts.includes("janitor.staging.barrels.gd"));
  assert.ok(hosts.includes("janitor.barrels.gd"));
  for (const name of [
    "games",
    "gaa",
    "babydoll",
    "hr",
    "ops",
    "learn",
    "park",
  ]) {
    assert.ok(hosts.includes(`${name}.barrels.gd`), name);
    assert.ok(hosts.includes(`${name}.staging.barrels.gd`), name);
  }
  assert.ok(hosts.includes("bishop.staging.barrels.gd"));
  assert.equal(hosts.includes("bishop.barrels.gd"), false);
  for (const gone of ["status", "developers"]) {
    assert.equal(hosts.includes(`${gone}.barrels.gd`), false, gone);
    assert.equal(hosts.includes(`${gone}.staging.barrels.gd`), false, gone);
  }
});

// A staging site sends its links through withStagingAddresses. An address that is
// not on the list would take the tester to the live homepage instead.
test("every staging address the shared link rule makes is on the allowlist", () => {
  const unknown = redirectRules()[2].expression;
  const written = spawnSync(
    "git",
    [
      "grep",
      "-hoE",
      "https://([a-z0-9-]+\\.)?(barrels\\.gd|babydollbeautybar\\.com)",
      "--",
      ...LINK_RULE_SOURCES,
    ],
    { encoding: "utf8" }
  );
  assert.equal(written.status, 0, written.stderr);
  const live = new Set([
    ...written.stdout.trim().split("\n"),
    ...PRODUCTION_ALLOWLIST.map((name) => `https://${name}.barrels.gd`),
  ]);
  // The status page has no staging copy, so the rule leaves its address alone.
  live.delete("https://status.barrels.gd");
  assert.ok(live.has("https://babydollbeautybar.com"));
  for (const address of live) {
    const { hostname } = new URL(withStagingAddresses(address));
    assert.ok(hostname.endsWith(".staging.barrels.gd"), address);
    assert.ok(unknown.includes(`"${hostname}"`), `${address}: ${hostname}`);
  }
});

test("a re-run is idempotent and a dashboard-made rule is adopted in place, keeping foreign rules", () => {
  const managed = redirectRules();
  const foreign = (name) => ({
    ref: name,
    description: name,
    expression: "true",
    action: "block",
    enabled: true,
  });
  // Already in place: nothing to do.
  const settled = withLive([foreign("a"), ...managed, foreign("b")], (file) =>
    python([REDIRECT, "--live-file", file])
  );
  assert.equal(settled.status, 0, settled.stderr);
  assert.ok(settled.stdout.includes("No change"), settled.stdout);
  // Dashboard-made rules (other refs, the babydoll one with its own name) are replaced, not duplicated.
  const dashboard = [
    foreign("a"),
    {
      ref: "d1",
      description: "Send babydoll to its own site",
      expression: '(http.host eq "babydoll.barrels.gd")',
      action: "redirect",
      enabled: true,
    },
    foreign("b"),
    {
      ref: "d2",
      description: "Redirect from WWW to root [Template]",
      expression: '(http.host eq "www.barrels.gd")',
      action: "redirect",
      enabled: true,
    },
    {
      ref: "d3",
      description: "Unbuilt and unknown hosts to the Barrels homepage",
      expression: "old",
      action: "redirect",
      enabled: true,
    },
    foreign("c"),
  ];
  const plan = withLive(dashboard, (file) =>
    python([REDIRECT, "--live-file", file])
  );
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(lines(plan.stdout, "replace").length, 3, plan.stdout);
  assert.equal(lines(plan.stdout, "add").length, 0);
  assert.ok(plan.stdout.includes("Dry run: nothing changed."));
});

test("a plan from a saved zone needs no token and can never write", () => {
  const result = withLive([], (file) =>
    python([REDIRECT, "--live-file", file], { env: { PATH: process.env.PATH } })
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lines(result.stdout, "add").length, 3);
  const refused = withLive([], (file) =>
    python([REDIRECT, "--live-file", file, "--apply"], {
      env: { PATH: process.env.PATH },
    })
  );
  assert.notEqual(refused.status, 0);
  assert.ok(refused.stderr.includes("read-only"));
  // Without the saved file the live plan reads the zone with GET only.
  const live = python(
    [
      "-c",
      [
        "import importlib.util, sys",
        "s = importlib.util.spec_from_file_location('c', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m)",
        "calls = []",
        "def fake(method, path, token, body=None):",
        "    calls.append(method)",
        "    return {'result': {'rules': []}}",
        "m._rules.call = fake",
        "code = m.main([])",
        "print('CALLS', ','.join(calls))",
        "sys.exit(code)",
      ].join("\n"),
      REDIRECT,
    ],
    {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_API_TOKEN: "test-token",
        CLOUDFLARE_ZONE_ID: "0".repeat(32),
      },
    }
  );
  assert.equal(live.status, 0, live.stderr);
  assert.ok(live.stdout.includes("CALLS GET\n"));
  assert.equal(live.stdout.includes(NO_WRITE), false);
});

test("account is covered by the never-cache rules in both environments (#2941: staging missed account)", () => {
  for (const [environment, domain] of [
    ["staging", "staging.barrels.gd"],
    ["production", "barrels.gd"],
  ]) {
    const rules = cacheRules(environment);
    for (const suffix of ["default-no-cache", "never-cache-private"]) {
      const rule = rules.find((item) => item.ref.endsWith(`-${suffix}`));
      assert.ok(
        rule.expression.includes(`"account.${domain}"`),
        `${suffix} ${environment}`
      );
    }
  }
});

test("/sw.js is never cached on the phone-app hosts, in both environments", () => {
  for (const [environment, domain] of [
    ["staging", "staging.barrels.gd"],
    ["production", "barrels.gd"],
  ]) {
    const rule = cacheRules(environment).find((item) =>
      item.ref.endsWith("-service-worker")
    );
    assert.ok(rule, environment);
    assert.equal(rule.action_parameters.cache, false);
    assert.ok(rule.expression.includes('http.request.uri.path eq "/sw.js"'));
    for (const host of ["shopkeeper", "salesbus", "janitor", "scan"])
      assert.ok(
        rule.expression.includes(`"${host}.${domain}"`),
        `${host}.${domain}`
      );
  }
});

test("the flight board is edge-cacheable on the API host: signed-out GETs, origin Cache-Control decides, cookies never", () => {
  for (const [environment, domain] of [
    ["staging", "staging.barrels.gd"],
    ["production", "barrels.gd"],
  ]) {
    const storm = cacheRules(environment).find((rule) =>
      rule.ref.endsWith("-storm-feeds")
    );
    assert.ok(
      storm.expression.includes(
        `(http.host eq "api.${domain}" and (http.request.uri.path eq "/api/v1/flights/board" or `
      )
    );
    assert.ok(
      storm.expression.startsWith('(http.request.method eq "GET") and (')
    );
    // Cookie or Authorization on the request means no cache, so a signed-in call never shares an answer.
    assert.ok(storm.expression.includes('http.cookie contains "_session"'));
    assert.ok(storm.expression.includes('== "authorization"'));
    // The edge keeps what the origin says (s-maxage=120, stale-while-revalidate=300); no header, no cache.
    assert.equal(storm.action_parameters.edge_ttl.mode, "bypass_by_default");
    assert.equal(storm.action_parameters.cache, true);
    // MBIA's browser always sends Origin: the board is cached per Origin by the default
    // cache key (no custom key: header keys are Enterprise only), and every other
    // storm path still bypasses on Origin.
    assert.equal(storm.action_parameters.cache_key, undefined);
    assert.ok(
      storm.expression.includes(
        '(any(lower(http.request.headers.names[*])[*] == "origin") and not http.request.uri.path eq "/api/v1/flights/board")'
      )
    );
  }
});

test("adoption matches ref and description first, then a rule that is exactly the host test, whatever the live order", () => {
  const managed = redirectRules();
  const unknown = managed[2];
  // The live allowlist rule quotes both hosts inside its expression.
  const live = {
    babydoll: {
      ref: "x1",
      description: "Send babydoll",
      expression: '(http.host eq "babydoll.barrels.gd")',
      action: "redirect",
      enabled: true,
    },
    www: {
      ref: "x2",
      description: "Redirect from WWW to root [Template]",
      expression: '(http.host eq "www.barrels.gd")',
      action: "redirect",
      enabled: true,
    },
    unknown: {
      ref: "x3",
      description: "Unbuilt and unknown hosts to the Barrels homepage",
      expression: unknown.expression,
      action: "redirect",
      enabled: true,
    },
  };
  const orders = [
    ["unknown", "babydoll", "www"],
    ["unknown", "www", "babydoll"],
    ["www", "unknown", "babydoll"],
    ["babydoll", "unknown", "www"],
    ["babydoll", "www", "unknown"],
  ];
  for (const order of orders) {
    const result = withLive(
      order.map((name) => live[name]),
      (file) => python([REDIRECT, "--live-file", file])
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      lines(result.stdout, "replace").length,
      3,
      `${order}: ${result.stdout}`
    );
    assert.equal(lines(result.stdout, "add").length, 0, order.join());
    assert.ok(result.stdout.includes("3 after"), `${order}: ${result.stdout}`);
  }
});

test("an empty --live-file is refused, with or without --apply, and never reaches the live path", () => {
  for (const extra of [[], ["--apply"]]) {
    const result = python([REDIRECT, "--live-file", "", ...extra], {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_API_TOKEN: "test-token",
        CLOUDFLARE_ZONE_ID: "0".repeat(32),
      },
    });
    assert.notEqual(result.status, 0);
    assert.ok(
      result.stderr.includes("--live-file needs a path"),
      result.stderr
    );
  }
  const cache = python(
    [CACHE, "--environment", "staging", "--live-file", "", "--apply"],
    {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_API_TOKEN: "test-token",
        CLOUDFLARE_ZONE_ID: "0".repeat(32),
      },
    }
  );
  assert.notEqual(cache.status, 0);
  assert.ok(cache.stderr.includes("--live-file needs a path"), cache.stderr);
});

test("the hosts file names the test that keeps it and the docs agreeing", () => {
  const comment = JSON.parse(
    readFileSync("scripts/production/cloudflare-hosts.json", "utf8")
  )._comment;
  assert.ok(comment.includes("cloudflare-proxy.test.mjs"));
  // The allowlist test above pins the 69 hosts; changing the list means changing it and docs/deployment.md together.
  assert.ok(comment.includes("pins"));
});
