// GMS Pro lives at gmspro.* (#4264); the old gmsdash.* host answers a permanent
// redirect to the same path. The app directory, package and compose service keep
// the name gmsdash. This pins the hostnames that must move together.
// Run: node --test scripts/production/gmspro-host.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");
const compose = read("infra/docker/docker-compose.deploy.yml");

const DOLLAR = String.fromCodePoint(36);
const PLACEHOLDER = /@([A-Z_]+)@/gu;
const SERVICE_END = /^ {2}\S/u;
const PUBLIC_HOSTS_LINE = /PUBLIC_HOSTS = \([^)]*"gmsdash", "gmspro"/u;

/** Writes compose interpolation as @NAME@ so no plain string holds a template marker. */
function c(text) {
  return text.replace(PLACEHOLDER, (_, name) => `${DOLLAR}{${name}}`);
}

function service(name) {
  const lines = compose.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `service ${name} not found`);
  const end = lines.findIndex((line, i) => i > start && SERVICE_END.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

test("web-gmsdash serves gmspro.* and its public URL, sign-in return and API link say gmspro", () => {
  const web = service("web-gmsdash");
  assert.ok(
    web.includes(
      c("routers.web-gmsdash@ROUTER_SUFFIX@.rule=Host(`gmspro.@BASE_DOMAIN@`)")
    )
  );
  assert.ok(
    web.includes(c("NEXT_PUBLIC_SITE_URL: https://gmspro.@BASE_DOMAIN@"))
  );
  assert.ok(
    service("api").includes(c("GMSDASH_APP_URL: https://gmspro.@BASE_DOMAIN@"))
  );
  assert.ok(service("web-auth").includes(c("https://gmspro.@BASE_DOMAIN@")));
});

test("the old gmsdash.* host has its own router and a permanent redirect that keeps the path", () => {
  const web = service("web-gmsdash");
  const old = c("routers.web-gmsdash-old@ROUTER_SUFFIX@");
  assert.ok(
    web.includes(`${old}.rule=Host(\`gmsdash.${c("@BASE_DOMAIN@")}\`)`)
  );
  assert.ok(web.includes(`${old}.tls.certresolver=letsencrypt`));
  assert.ok(
    web.includes(
      `${old}.middlewares=${DOLLAR}{STAGING_WEB_MIDDLEWARES:+${c("@STAGING_WEB_MIDDLEWARES@")},}gmsdash-to-gmspro${c("@ROUTER_SUFFIX@")}`
    )
  );
  assert.ok(web.includes("redirectregex.permanent=true"));
  // Compose turns $$ into $, so Traefik receives a numbered group: path and query survive.
  assert.ok(
    web.includes(
      c(
        `redirectregex.replacement=https://gmspro.@BASE_DOMAIN@/${DOLLAR}${DOLLAR}{1}`
      )
    )
  );
  assert.ok(web.includes("redirectregex.regex=^https?://[^/]+/(.*)"));
});

test("no compose line other than the redirect still names gmsdash.* as a host", () => {
  const needle = c("gmsdash.@BASE_DOMAIN@");
  const hits = compose
    .split("\n")
    .filter((line) => line.includes(needle))
    .filter(
      (line) =>
        !(line.includes("web-gmsdash-old") || line.trim().startsWith("#"))
    );
  assert.deepEqual(hits, []);
});

/** Every string value in a parsed JSON document that is an https URL, as a URL. */
function urlsIn(value) {
  if (typeof value === "string") {
    return URL.canParse(value) && value.startsWith("https://")
      ? [new URL(value)]
      : [];
  }
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(urlsIn);
  }
  return [];
}

/** Hostnames compared exactly: never a substring of the URL text. */
function hostnamesIn(path) {
  return new Set(urlsIn(JSON.parse(read(path))).map((url) => url.hostname));
}

test("staging smoke, the service catalogue and the edge host list use the new host", () => {
  const smoke = hostnamesIn("scripts/ops/staging-smoke.checks.json");
  assert.ok(smoke.has("gmspro.staging.barrels.gd"));
  assert.ok(!smoke.has("gmsdash.staging.barrels.gd"));
  const catalogue = hostnamesIn("packages/ui/src/lib/service-catalogue.json");
  assert.ok(catalogue.has("gmspro.barrels.gd"));
  assert.ok(catalogue.has("gmspro.staging.barrels.gd"));
  assert.ok(!catalogue.has("gmsdash.barrels.gd"));
  assert.match(
    read("scripts/production/cloudflare_rulesets.py"),
    PUBLIC_HOSTS_LINE
  );
});

test("tofu adds the gmspro staging host and keeps the gmsdash one", () => {
  const main = read("infra/cloudflare/tofu/staging/main.tf");
  assert.ok(main.includes('hostname           = "gmspro.staging.barrels.gd"'));
  assert.ok(main.includes('hostname           = "gmsdash.staging.barrels.gd"'));
  assert.ok(
    read("infra/cloudflare/tofu/staging/variables.tf").includes(
      'variable "gmspro_target"'
    )
  );
});
