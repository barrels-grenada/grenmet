import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Issue #2972 (dev parity, #2968): local development runs the backend like
// production. This guardrail reads the deploy compose and the two local composes
// and fails when they drift outside the explicit allowlists below. A deliberate
// new difference is added to the allowlist and to "Production parity" in
// docs/api/development.md in the same change.
const read = (path) =>
  readFileSync(
    fileURLToPath(new URL(`../../${path}`, import.meta.url)),
    "utf8"
  );

const MEM_LIMIT_RE = /^ {4}mem_limit: (\S+?)(?:\s+#.*)?$/mu;
const COMMAND_RE = /^ {4}command: (.+)$/mu;
const IMAGE_RE = /^ {4}image: (\S+)$/mu;
const SERVICE_KEY_RE = /^ {4}[^\s#]/u;
const ENV_KEY_RE = /^ {6}(?:- )?['"]?([A-Z][A-Z0-9_]*)[:=]/u;
const POSTGIS_RE = /^postgis\/postgis:(\d+)-/u;
const DIGEST_END_RE = /@sha256:[0-9a-f]{64}$/u;
const DEPLOY_PG_RE = /image: \$\{CORE_POSTGRES_IMAGE:\?.*PostgreSQL 18/u;
const LOCAL_REDIS_RE = /^redis:7[^@\s]*@sha256:[0-9a-f]{64}$/u;
const DEPLOY_REDIS_RE = /image: \$\{CORE_REDIS_IMAGE:\?.*Redis 7/u;
const REDIS_IMAGE_LINE_RE = /image: redis:7-alpine@sha256:[0-9a-f]{64}/u;
const NHC_MEM_LINE_RE = /^ {4}mem_limit: 640m.*\n/mu;
const SERVICE_HEADER = /^ {2}([a-z][a-z0-9-]*):$/u;
const TOP_LEVEL = /^[a-z]/u;
const DATABASE_FIELD = /^ +DATABASE_URL\s*:/mu;
const ENV_PREFIX = /env_prefix\s*=\s*["']([A-Z0-9_]+)["']/u;
const WORKER_HOOK = /^ +(?:jobs|worker_modules|notification_sweeps)\s*=/mu;

// Database settings a worker module reads that the worker is deliberately not
// given. Each entry says why.
const WORKER_DATABASES_LEFT_OUT = new Map([
  [
    "JANITORIAL_DATABASE_URL",
    "the photo sweep deletes uploads and has never run on the servers; switching it on is the owner's decision",
  ],
]);

// Backend services that must exist in both. The deploy `db` is `postgres` in
// the local infra compose.
const BACKEND = ["prestart", "api", "worker", "nhc-worker", "redis", "db"];
const LOCAL_NAME = { db: "postgres" };
const MEM_SERVICES = ["db", "prestart", "api", "redis", "worker", "nhc-worker"];

// Env keys the production API container sets that local omits on purpose.
const DEPLOY_ONLY_ENV = new Set([
  // App base URLs (the web apps run on next dev locally)
  "ACCOUNT_APP_URL",
  "API_BASE_URL",
  "AUTH_FRONTEND_URL",
  "BARRELS_ADMIN_APP_URL",
  "BOOKINGS_APP_URL",
  "BUS_APP_URL",
  "CAP_APP_URL",
  "CARPARK_APP_URL",
  "CMS_APP_URL",
  "DOCS_APP_URL",
  "DOMAIN",
  "EVENTS_APP_URL",
  "GAA_ADMIN_APP_URL",
  "GMSDASH_APP_URL",
  "HR_APP_URL",
  "JANITOR_APP_URL",
  "MBIA_APP_URL",
  "OPS_APP_URL",
  "NEWSLETTER_POSTS_FEED_URL",
  "NOTIFICATIONS_WEB_BASE_URL",
  "SALESBUS_APP_URL",
  "SHOPKEEPER_APP_URL",
  "SIGNAL_APP_URL",
  "SUBSCRIPTIONS_SITE_URLS",
  "TICKETING_APP_URL",
  "WEATHER_APP_URL",
  // Third-party credentials and integrations (no real providers locally)
  "AUTH_TOTP_ENCRYPTION_KEYS",
  "AUTH_TURNSTILE_SECRET_KEY",
  "BARRELS_CONTACT_RECIPIENT",
  "BILLING_STRIPE_LIVE_ENABLED",
  "BILLING_STRIPE_PRICES",
  "CDSAPI_KEY",
  "CDSAPI_URL",
  "CMS_DISTRIBUTION_SECRET",
  "COPERNICUSMARINE_SERVICE_PASSWORD",
  "COPERNICUSMARINE_SERVICE_USERNAME",
  "EMAIL_HASH_PEPPER",
  "EREGISTER_OBS_RECIPIENTS",
  "EVENTS_SCAN_SIGNING_KEY",
  "EVENTS_TURNSTILE_ENABLED",
  "EVENTS_TURNSTILE_HOSTNAMES",
  "FLIGHTS_OPENSKY_ENABLED",
  "MODELS_GUIDANCE_ENABLED",
  "GMS_DATA_REQUEST_RECIPIENT",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "MBIA_CONTACT_RECIPIENT",
  "MONITORING_PROBE_TOKEN",
  "OPENSKY_CLIENT_ID",
  "OPENSKY_CLIENT_SECRET",
  "ORG_SECRET_ENCRYPTION_KEYS",
  "PAYMENTS_STRIPE_CANCEL_URL",
  "PAYMENTS_STRIPE_SECRET_KEY",
  "PAYMENTS_STRIPE_SUCCESS_URL",
  "PAYMENTS_STRIPE_WEBHOOK_SECRET",
  "PAYMENTS_WIPAY_COUNTRY_CODE",
  "PAYMENTS_WIPAY_FEE_STRUCTURE",
  "PAYMENTS_WIPAY_METHOD",
  "PAYMENTS_WIPAY_ORIGIN",
  "PAYMENTS_WIPAY_RESPONSE_URL",
  "PAYSLIP_HMAC_KEYS",
  "PUBLIC_CLIENT_EMAIL_CODE_ENABLED",
  "TRANSPORT_OFFICE_PHONE",
  "TRUSTED_WEB_SECRET",
  "TURNSTILE_EMERGENCY_OFF",
  "TURNSTILE_ENABLED",
  "TURNSTILE_SECRET_KEY",
  "HR_SSO_CLIENT_SECRET",
  "WEATHER_SSO_CLIENT_SECRET",
  "WEBPUSH_CONTACT",
  "WEBPUSH_VAPID_PRIVATE_KEY",
  "WEBPUSH_VAPID_PUBLIC_KEY",
  "WIS2BOX_S3_ACCESS_KEY_ID",
  "WIS2BOX_S3_BUCKET",
  "WIS2BOX_S3_ENDPOINT_URL",
  "WIS2BOX_S3_SECRET_ACCESS_KEY",
  "WIS2BOX_TOPIC_HIERARCHY",
  "WXWATCH_INGEST_TOKEN",
  "WXWATCH_RECEIVER_TOKEN",
  // Tuning, switches and limits
  "AUTH_PRIVILEGED_MFA_MODE",
  "BOOKINGS_SELF_SIGNUP_ENABLED",
  "DB_IDLE_IN_TRANSACTION_TIMEOUT",
  "DB_MAX_OVERFLOW",
  "DB_POOL_RECYCLE",
  "DB_POOL_SIZE",
  "DB_POOL_TIMEOUT",
  "EREGISTER_DB_NAME",
  "EREGISTER_SEND_REQUIRE_ACCEPTED",
  "MIGRATION_LOCK_TIMEOUT",
  "NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS",
  "SENTRY_RELEASE",
  "SOCIAL_IMAGE_HOSTS",
  "SOCIAL_LINK_HOSTS",
  "TELEMETRY_ENABLED",
  "TELEMETRY_ENVIRONMENT",
  "TELEMETRY_REDIS_URL",
  "VISITOR_IP_PROXY_HOPS",
  "WEB_CONCURRENCY",
  "WXPRODUCTS_DB_NAME",
  "WXWATCH_FEED_IGNORED_SOURCES",
]);

// Env keys local sets for the API that production leaves at the app default.
const LOCAL_ONLY_ENV = new Set([
  // Third-party credentials and integrations (no real providers locally)
  "ACCESS_TOKEN_EXPIRE_MINUTES",
  "EMAIL_RESET_TOKEN_EXPIRE_HOURS",
  "SESSION_ACCESS_TOKEN_EXPIRE_MINUTES",
  "SMTP_PASSWORD",
  // Tuning, switches and limits
  "API_V1_STR",
  "BROWSER_SESSION_COOKIE_NAME",
  "CAP_JOB_BATCH_SIZE",
  "CAP_JOB_MAX_ATTEMPTS",
  "CAP_JOB_POLL_SECONDS",
  "EMAILS_FROM_NAME",
  "EMAIL_TEST_USER",
  "LOGIN_FAILURE_WINDOW_SECONDS",
  "LOGIN_LOCKOUT_SECONDS",
  "LOGIN_MAX_FAILED_ATTEMPTS",
  "SESSION_EXPIRE_DAYS",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SSL",
  "SMTP_TLS",
  "SMTP_USER",
  "STORAGE_PRESIGN_EXPIRY_SECONDS",
  "WXWATCH_LOCAL_IMAGES_DIR",
]);

function parseServices(text) {
  const blocks = new Map();
  let inServices = false;
  let current = null;
  for (const line of text.split("\n")) {
    if (TOP_LEVEL.test(line)) {
      inServices = line === "services:";
      current = null;
      continue;
    }
    const header = inServices ? SERVICE_HEADER.exec(line) : null;
    if (header) {
      current = header[1];
      blocks.set(current, []);
    } else if (current) {
      blocks.get(current).push(line);
    }
  }
  return new Map([...blocks].map(([name, body]) => [name, body.join("\n")]));
}

function mergeServices(...texts) {
  return new Map(texts.flatMap((text) => [...parseServices(text)]));
}

function mem(body) {
  return MEM_LIMIT_RE.exec(body)?.[1] ?? null;
}

function command(body) {
  return COMMAND_RE.exec(body)?.[1] ?? null;
}

function image(body) {
  return IMAGE_RE.exec(body)?.[1] ?? null;
}

function envKeys(body) {
  const start = body.indexOf("\n    environment:");
  if (start === -1) {
    return new Set();
  }
  const keys = new Set();
  for (const line of body
    .slice(start + 1)
    .split("\n")
    .slice(1)) {
    if (SERVICE_KEY_RE.test(line)) {
      break;
    }
    const key = ENV_KEY_RE.exec(line);
    if (key) {
      keys.add(key[1]);
    }
  }
  return keys;
}

function templateKeys(text) {
  return new Set(
    [...text.matchAll(/^([A-Z][A-Z0-9_]*)=/gmu)].map((match) => match[1])
  );
}

function postgresMajor(ref) {
  return POSTGIS_RE.exec(ref)?.[1] ?? null;
}

// Returns a list of drift problems; empty means local matches production.
function findDrift({ deploy, local, localEnvTemplate }) {
  const problems = [];
  for (const name of BACKEND) {
    if (!deploy.has(name)) {
      problems.push(`deploy compose has no ${name} service`);
    }
    if (!local.has(LOCAL_NAME[name] ?? name)) {
      problems.push(`local compose has no ${LOCAL_NAME[name] ?? name} service`);
    }
  }
  if (problems.length > 0) {
    return problems;
  }

  const localDb = image(local.get("postgres"));
  const deployDb = deploy.get("db");
  if (postgresMajor(localDb) !== "18" || !DIGEST_END_RE.test(localDb)) {
    problems.push(
      `local Postgres must be a digest-pinned postgis/postgis 18 image, got ${localDb}`
    );
  }
  if (!DEPLOY_PG_RE.test(deployDb)) {
    problems.push(
      "deploy db must take CORE_POSTGRES_IMAGE and say PostgreSQL 18"
    );
  }

  const localRedis = image(local.get("redis"));
  if (!LOCAL_REDIS_RE.test(localRedis)) {
    problems.push(
      `local Redis must be a digest-pinned redis:7 image, got ${localRedis}`
    );
  }
  if (!DEPLOY_REDIS_RE.test(deploy.get("redis"))) {
    problems.push("deploy redis must take CORE_REDIS_IMAGE and say Redis 7");
  }
  const deployFlags = command(deploy.get("redis"));
  const localFlags = command(local.get("redis"));
  if (deployFlags !== localFlags) {
    problems.push(
      `Redis command differs: local "${localFlags}", deploy "${deployFlags}"`
    );
  }

  for (const name of MEM_SERVICES) {
    const localMem = mem(local.get(LOCAL_NAME[name] ?? name));
    const deployMem = mem(deploy.get(name));
    if (localMem !== deployMem) {
      problems.push(
        `${name} mem_limit differs: local ${localMem}, deploy ${deployMem}`
      );
    }
  }

  const deployEnv = envKeys(deploy.get("api"));
  const localEnv = new Set([...envKeys(local.get("api")), ...localEnvTemplate]);
  for (const key of [...deployEnv].sort()) {
    if (!(localEnv.has(key) || DEPLOY_ONLY_ENV.has(key))) {
      problems.push(
        `production sets ${key} for the API but local does not (add it locally or to DEPLOY_ONLY_ENV)`
      );
    }
  }
  for (const key of [...localEnv].sort()) {
    if (!(deployEnv.has(key) || LOCAL_ONLY_ENV.has(key))) {
      problems.push(
        `local sets ${key} for the API but production does not (add it to production or to LOCAL_ONLY_ENV)`
      );
    }
  }
  return problems;
}

function load() {
  return {
    deploy: parseServices(read("infra/docker/docker-compose.deploy.yml")),
    local: mergeServices(
      read("infra/docker/docker-compose.yml"),
      read("apps/api/fastapi/docker-compose.yml")
    ),
    localEnvTemplate: templateKeys(read("apps/api/fastapi/.env.local.example")),
  };
}

const real = load();

test("local compose matches the deploy compose outside the allowlists", () => {
  assert.deepEqual(findDrift(real), []);
});

test("every backend service is present in both composes", () => {
  for (const name of BACKEND) {
    assert.ok(real.deploy.has(name), `deploy has ${name}`);
    assert.ok(real.local.has(LOCAL_NAME[name] ?? name), `local has ${name}`);
  }
});

test("deployed workers get the API runtime URLs for their databases", () => {
  // The main worker loads jobs, outbox handlers and sweeps from manifests.
  // The separate NHC queue reads the WxWatch archive directly.
  const required = new Set();
  const src = "apps/api/fastapi/src";
  for (const path of globSync(`${src}/*/config.py`, {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
  })) {
    const config = read(path);
    if (!DATABASE_FIELD.test(config)) {
      continue;
    }
    const prefix = ENV_PREFIX.exec(config)?.[1];
    assert.ok(prefix, `Missing database settings prefix in ${path}`);
    if (WORKER_HOOK.test(read(path.replace("config.py", "register.py")))) {
      required.add(`${prefix}DATABASE_URL`);
    }
  }
  assert.ok(required.has("WXPRODUCTS_DATABASE_URL"));
  for (const [name, reason] of WORKER_DATABASES_LEFT_OUT) {
    assert.ok(required.delete(name), `stale exception ${name}: ${reason}`);
  }
  const api = real.deploy.get("api").split("\n");
  for (const [service, names] of [
    ["worker", required],
    ["nhc-worker", new Set(["WXWATCH_DATABASE_URL"])],
  ]) {
    const body = real.deploy.get(service);
    const keys = [...envKeys(body)].filter((key) =>
      key.endsWith("_DATABASE_URL")
    );
    assert.deepEqual(new Set(keys), names, `${service} database settings`);
    const lines = body.split("\n");
    for (const name of names) {
      const line = api.find((entry) => entry.startsWith(`      ${name}:`));
      assert.ok(line?.includes(":?"), `api must require ${name}`);
      assert.ok(
        lines.includes(line),
        `${service} must use the API runtime setting for ${name}`
      );
    }
  }
});

test("API and worker accept the same optional list of paused collectors", () => {
  const name = "WXWATCH_FEED_IGNORED_SOURCES";
  for (const service of ["api", "worker"]) {
    const lines = real.deploy.get(service).split("\n");
    assert.ok(lines.includes(`      ${name}: \${${name}:-}`), service);
  }
});

test("allowlists hold no stale entries", () => {
  const deployEnv = envKeys(real.deploy.get("api"));
  const localEnv = new Set([
    ...envKeys(real.local.get("api")),
    ...real.localEnvTemplate,
  ]);
  for (const key of DEPLOY_ONLY_ENV) {
    assert.ok(deployEnv.has(key), `${key} is no longer set by production`);
    assert.ok(
      !localEnv.has(key),
      `${key} is now set locally: remove it from DEPLOY_ONLY_ENV`
    );
  }
  for (const key of LOCAL_ONLY_ENV) {
    assert.ok(localEnv.has(key), `${key} is no longer set locally`);
    assert.ok(
      !deployEnv.has(key),
      `${key} is now set by production: remove it from LOCAL_ONLY_ENV`
    );
  }
});

function withLocal(file, edit) {
  const text = edit(read(file));
  return {
    ...real,
    local: mergeServices(
      file === "infra/docker/docker-compose.yml"
        ? text
        : read("infra/docker/docker-compose.yml"),
      file === "apps/api/fastapi/docker-compose.yml"
        ? text
        : read("apps/api/fastapi/docker-compose.yml")
    ),
  };
}

test("fails when a local Redis flag changes", () => {
  const drift = findDrift(
    withLocal("apps/api/fastapi/docker-compose.yml", (text) =>
      text.replace("--maxmemory 96mb", "--maxmemory 512mb")
    )
  );
  assert.ok(
    drift.some((line) => line.startsWith("Redis command differs")),
    drift.join("\n")
  );
});

test("fails when a local Redis flag is dropped", () => {
  const drift = findDrift(
    withLocal("apps/api/fastapi/docker-compose.yml", (text) =>
      text.replace(" --maxmemory-policy noeviction", "")
    )
  );
  assert.ok(
    drift.some((line) => line.startsWith("Redis command differs")),
    drift.join("\n")
  );
});

test("fails when the local Redis image is unpinned", () => {
  const drift = findDrift(
    withLocal("apps/api/fastapi/docker-compose.yml", (text) =>
      text.replace(REDIS_IMAGE_LINE_RE, "image: redis:7-alpine")
    )
  );
  assert.ok(
    drift.some((line) => line.startsWith("local Redis must be")),
    drift.join("\n")
  );
});

test("fails when a local memory limit changes", () => {
  const api = findDrift(
    withLocal("apps/api/fastapi/docker-compose.yml", (text) =>
      text.replace("mem_limit: 1g", "mem_limit: 2g")
    )
  );
  assert.ok(
    api.some((line) => line.startsWith("api mem_limit differs")),
    api.join("\n")
  );
  const db = findDrift(
    withLocal("infra/docker/docker-compose.yml", (text) =>
      text.replace("mem_limit: 768m", "mem_limit: 1g")
    )
  );
  assert.ok(
    db.some((line) => line.startsWith("db mem_limit differs")),
    db.join("\n")
  );
});

test("fails when a local memory limit is removed", () => {
  const drift = findDrift(
    withLocal("apps/api/fastapi/docker-compose.yml", (text) =>
      text.replace(NHC_MEM_LINE_RE, "")
    )
  );
  assert.ok(
    drift.some((line) => line.startsWith("nhc-worker mem_limit differs")),
    drift.join("\n")
  );
});

test("fails when local Postgres moves off major 18", () => {
  const drift = findDrift(
    withLocal("infra/docker/docker-compose.yml", (text) =>
      text.replace("postgis/postgis:18-3.7", "postgis/postgis:17-3.5")
    )
  );
  assert.ok(
    drift.some((line) => line.startsWith("local Postgres must be")),
    drift.join("\n")
  );
});

test("fails when a backend service disappears locally", () => {
  const drift = findDrift(
    withLocal("apps/api/fastapi/docker-compose.yml", (text) =>
      text.replace("  nhc-worker:", "  nhc-worker-renamed:")
    )
  );
  assert.ok(
    drift.includes("local compose has no nhc-worker service"),
    drift.join("\n")
  );
});

test("fails when production adds an API env key local does not know", () => {
  const drift = findDrift({
    ...real,
    deploy: new Map(
      [...real.deploy].map(([name, body]) => [
        name,
        name === "api"
          ? body.replace(
              "    environment:\n",
              "    environment:\n      NEW_PROD_ONLY_FLAG: one\n"
            )
          : body,
      ])
    ),
  });
  assert.ok(
    drift.some((line) => line.includes("NEW_PROD_ONLY_FLAG")),
    drift.join("\n")
  );
});
