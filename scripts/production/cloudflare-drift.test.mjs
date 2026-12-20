// The Cloudflare drift check (scripts/production/cloudflare-drift-check.py): the
// comparison of hosts per rule, run offline against a saved copy of the zone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const CHECK = "scripts/production/cloudflare-drift-check.py";
const PRINT_ARGS = {
  http_request_dynamic_redirect: [
    "scripts/production/cloudflare-redirect-rules.py",
    "--print",
  ],
  http_request_late_transform: [
    "scripts/production/cloudflare-origin-header.py",
    "--print",
  ],
  http_request_cache_settings: [
    "scripts/production/cloudflare-cache-rules.py",
    "--print",
  ],
};
const ENVIRONMENTS = ["production", "staging"];

function printed(script, args) {
  const result = spawnSync("python3", [script, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// The zone as the scripts would leave it: every phase from the scripts' own --print.
function zone() {
  const out = {};
  for (const [phase, [script, flag]] of Object.entries(PRINT_ARGS)) {
    out[phase] =
      phase === "http_request_dynamic_redirect"
        ? printed(script, [flag])
        : ENVIRONMENTS.flatMap((env) =>
            printed(script, ["--environment", env, flag])
          );
  }
  return out;
}

function check(live) {
  const dir = mkdtempSync(join(tmpdir(), "cf-drift-"));
  try {
    const file = join(dir, "zone.json");
    writeFileSync(file, JSON.stringify(live));
    return spawnSync("python3", [CHECK, "--live-file", file], {
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RE_DRIFT = /DRIFT/u;
const RE_CACHE_DRIFT =
  /DRIFT +cache \(staging\) grenmet-staging-default-no-cache: missing live: gmspro\.staging\.barrels\.gd; extra live: old\.staging\.barrels\.gd/u;
const RE_ORIGIN_DRIFT =
  /origin header \(production\) grenmet-production-origin-secret: rule absent from the live zone; missing live: .*api\.barrels\.gd/u;

test("a zone built from the scripts has no drift", () => {
  const result = check(zone());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, RE_DRIFT);
});

test("a host missing from a live rule and an extra one are named per rule", () => {
  const live = zone();
  const cache = live.http_request_cache_settings.find(
    (rule) => rule.ref === "grenmet-staging-default-no-cache"
  );
  cache.expression = cache.expression
    .replaceAll('"gmspro.staging.barrels.gd" ', "")
    .replaceAll("}", ' "old.staging.barrels.gd"}');
  const result = check(live);
  assert.equal(result.status, 1);
  assert.match(result.stdout, RE_CACHE_DRIFT);
  assert.equal(result.stdout.match(/DRIFT/gu).length, 1);
});

test("a rule absent from the live zone is reported in full", () => {
  const live = zone();
  live.http_request_late_transform = [];
  const result = check(live);
  assert.equal(result.status, 1);
  assert.match(result.stdout, RE_ORIGIN_DRIFT);
});

test("an adopted dashboard redirect rule is matched by description", () => {
  const live = zone();
  for (const rule of live.http_request_dynamic_redirect) {
    if (rule.ref === "grenmet-zone-www-to-root") {
      rule.ref = "dashboard-made-ref";
    }
  }
  const result = check(live);
  assert.equal(result.status, 0, result.stdout);
});
