import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  RECOVERY_IMAGE,
  recoverySettings,
  renderScriptApproving,
} from "./recovery-fixture.mjs";

const SENTRY_CRONS_FROM_VARS =
  /^\s+SENTRY_CRONS_ENABLED: \$\{\{ vars\.SENTRY_CRONS_ENABLED \}\}$/mu;
const NEWSLETTER_DIGEST_FROM_VARS =
  /^\s+NEWSLETTER_DIGEST_ENABLED: \$\{\{ vars\.NEWSLETTER_DIGEST_ENABLED \}\}$/mu;
const SELF_SIGNUP_FROM_VARS =
  /^\s+BOOKINGS_SELF_SIGNUP_ENABLED: \$\{\{ vars\.BOOKINGS_SELF_SIGNUP_ENABLED \}\}$/mu;
const EMERGENCY_OFF_FROM_VARS =
  /^\s+TURNSTILE_EMERGENCY_OFF: \$\{\{ vars\.TURNSTILE_EMERGENCY_OFF \}\}$/mu;
const EMERGENCY_OFF_IN_COMPOSE =
  /^TURNSTILE_EMERGENCY_OFF: \$\{TURNSTILE_EMERGENCY_OFF:-false\}$/u;
const EVENTS_TURNSTILE_FROM_VARS =
  /^\s+EVENTS_TURNSTILE_ENABLED: \$\{\{ vars\.EVENTS_TURNSTILE_ENABLED \}\}$/mu;
const BILLING_LIVE_FROM_VARS =
  /^\s+BILLING_STRIPE_LIVE_ENABLED: \$\{\{ vars\.BILLING_STRIPE_LIVE_ENABLED \|\| 'false' \}\}$/mu;
const PEPPER_RENDERED = /^EMAIL_HASH_PEPPER=".+"$/mu;
const PEPPER_REQUIRED = /EMAIL_HASH_PEPPER is required/u;
const WIPAY_FROM_SECRETS = /secrets\.PAYMENTS_WIPAY_/u;
const BILLING_LIVE_IN_COMPOSE =
  /^\s+BILLING_STRIPE_LIVE_ENABLED: \$\{BILLING_STRIPE_LIVE_ENABLED:-false\}$/gmu;

// A well-formed (not real) htpasswd bcrypt line, as `htpasswd -nbB` prints it.
const HTPASSWD_ENTRY = (user) => `${user}:$2y$05$${"a".repeat(53)}`;

const BOT_CHECK_ON = {
  TURNSTILE_ENABLED: "true",
  TURNSTILE_SECRET_KEY: "turnstile-test-secret-01",
  AUTH_TURNSTILE_SECRET_KEY: "auth-turnstile-test-secret-01",
};

function fixture(directory) {
  const env = {
    ...process.env,
    CORE_POSTGRES_IMAGE: `postgres:17@sha256:${"a".repeat(64)}`,
    CORE_REDIS_IMAGE: `redis:7-alpine@sha256:${"b".repeat(64)}`,
    CORE_PRIVATE_IP: "10.10.0.2",
    DEPLOY_IMAGE_TAG: `sha-${"a".repeat(40)}`,
  };
  env.NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS = undefined;
  env.AUTH_PRIVILEGED_MFA_MODE = undefined;
  env.AUTH_TOTP_ENCRYPTION_KEYS = undefined;
  env.ORG_SECRET_ENCRYPTION_KEYS = undefined;
  env.PAYMENTS_STRIPE_SECRET_KEY = undefined;
  env.CORE_PGDATA_VOLUME = undefined;
  env.POSTGIS_RESTORE_VERIFIED = undefined;
  for (const key of [
    "POSTGRES_USER",
    "POSTGRES_PASSWORD",
    "FASTAPI_DB_PASSWORD",
    "SECRET_KEY",
    "FIRST_SUPERUSER",
    "FIRST_SUPERUSER_PASSWORD",
    "GAA_ADMIN_SSO_CLIENT_SECRET",
    "CMS_SSO_CLIENT_SECRET",
    "TRUSTED_WEB_SECRET",
    "EMAIL_HASH_PEPPER",
    "RESEND_API_KEY",
    "EMAIL",
    "USERNAME",
    "HASHED_PASSWORD",
    "PAYLOAD_SECRET",
  ])
    env[key] = `test-only-configuration-value-32-characters-${key}`;
  env.ADMINER_BASIC_AUTH_USERS = HTPASSWD_ENTRY("dba");
  // Staging refuses to render with the origin gate off: Cloudflare Access is its
  // only gate. Tests that need the switch off render production or override it.
  env.CLOUDFLARE_PROXY_ENABLED = "true";
  env.CLOUDFLARE_ORIGIN_SECRET = "a1b2c3d4".repeat(8);
  // Production refuses to render without the bot check (#2665); staging ignores it.
  Object.assign(env, BOT_CHECK_ON);
  env.TURNSTILE_EMERGENCY_OFF = undefined;
  const lines = [
    "FASTAPI_DB_USER=app_runtime",
    "ENVIRONMENT=staging",
    "PGDATA_VOLUME=grenmet-staging_pgdata-staging",
  ];
  for (const domain of [
    "WXWATCH",
    "WXPRODUCTS",
    "EREGISTER",
    "TRANSPORT",
    "JANITORIAL",
    "CMS",
  ]) {
    lines.push(
      `${domain}_DB_USER=${domain.toLowerCase()}`,
      `${domain}_DB_NAME=${domain.toLowerCase()}`
    );
    env[`${domain}_DB_PASSWORD`] = "p@ss$word'with\\slashes";
  }
  const config = join(directory, "config.txt");
  writeFileSync(config, lines.join("\n"));
  return { env, config, destination: join(directory, "runtime.txt") };
}

test("runtime configuration protects quoting, URL credentials and permissions", () => {
  const directory = mkdtempSync(join(tmpdir(), "delivery-env-"));
  try {
    const { env, config, destination } = fixture(directory);
    env.PAYLOAD_SECRET = "literal-$dollar-'quote'-and-\\slash-32-characters";
    execFileSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env }
    );
    // biome-ignore lint/suspicious/noBitwiseOperators: mask file type bits to verify secret permissions.
    assert.equal(statSync(destination).mode & 0o777, 0o600);
    const model = join(directory, "compose.yml");
    writeFileSync(
      model,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal Docker Compose interpolation under test.
      "services:\n  probe:\n    image: busybox\n    environment:\n      PAYLOAD_SECRET: ${PAYLOAD_SECRET}\n      URL: ${CMS_DATABASE_URL}\n"
    );
    const parsed = JSON.parse(
      execFileSync(
        "docker",
        [
          "compose",
          "--env-file",
          destination,
          "-f",
          model,
          "config",
          "--format",
          "json",
        ],
        {
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
          encoding: "utf8",
        }
      )
    );
    assert.equal(
      parsed.services.probe.environment.PAYLOAD_SECRET.replaceAll("$$", "$"),
      env.PAYLOAD_SECRET
    );
    assert.equal(
      decodeURIComponent(
        new URL(parsed.services.probe.environment.URL).password
      ),
      env.CMS_DB_PASSWORD
    );
    assert.ok(readFileSync(destination, "utf8").includes('TAG="staging-sha-'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("rejects missing secrets, multiline values and mutable references without echoing values", () => {
  for (const change of [
    { CMS_DB_PASSWORD: "" },
    { FASTAPI_DB_PASSWORD: "" },
    { SECRET_KEY: "DO-NOT-ECHO\ninvalid" },
    { DEPLOY_IMAGE_TAG: "latest" },
    { CORE_REDIS_IMAGE: "redis:latest" },
    { TELEMETRY_ENABLED: "TRUE" },
    { SENTRY_CRONS_ENABLED: "yes" },
    { TELEMETRY_WORKER_HEARTBEAT_URL: "https://example.test/DO-NOT-ECHO" },
    {
      TELEMETRY_WORKER_HEARTBEAT_URL:
        "https://uptime.betterstack.com:DO-NOT-ECHO/api/v1/heartbeat/token",
    },
    {
      TELEMETRY_WORKER_HEARTBEAT_URL:
        "https://uptime.betterstack.com/api/v1/heartbeat/",
    },
    {
      TELEMETRY_WORKER_HEARTBEAT_URL:
        "https://uptime.betterstack.com/api/v1/heartbeat/DO-NOT-ECHO?token=private",
    },
  ]) {
    const directory = mkdtempSync(join(tmpdir(), "delivery-env-"));
    try {
      const { env, config, destination } = fixture(directory);
      const result = spawnSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        { env: { ...env, ...change }, encoding: "utf8" }
      );
      assert.notEqual(result.status, 0);
      assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("staging and production pass integrations to the intended services", () => {
  for (const deploymentEnvironment of ["staging", "production"]) {
    const directory = mkdtempSync(join(tmpdir(), "integration-config-"));
    try {
      const { env, config, destination } = fixture(directory);
      writeFileSync(
        config,
        readFileSync(`infra/docker/${deploymentEnvironment}.env`, "utf8")
      );
      Object.assign(env, {
        SENTRY_DSN: "https://unused@example.test/1",
        SENTRY_DSN_STAGING: "https://stage@example.test/1",
        SENTRY_DSN_PRODUCTION: "https://prod@example.test/2",
        NEXT_PUBLIC_POSTHOG_KEY: "phc_test",
        NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
        BILLING_STRIPE_SECRET_KEY:
          deploymentEnvironment === "staging"
            ? "sk_test_fixture"
            : "sk_live_fixture",
        BILLING_STRIPE_LIVE_ENABLED:
          deploymentEnvironment === "staging" ? "false" : "true",
        BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
        BILLING_STRIPE_PRICE_ID: "price_fixture",
        BILLING_STRIPE_PRICES: '{"bookings-monthly:XCD": "price_fixture"}',
        BILLING_CHECKOUT_SUCCESS_URL:
          "https://auth.example.test/?checkout=success",
        BILLING_CHECKOUT_CANCEL_URL:
          "https://auth.example.test/?checkout=cancelled",
        GOOGLE_CLIENT_ID: "fixture.apps.googleusercontent.com",
        GOOGLE_CLIENT_SECRET: "fixture-only",
        EMAIL_RENDER_SECRET: "fixture-only",
        RESEND_WEBHOOK_SECRET: "whsec_fixture",
        TELEMETRY_ENABLED: "true",
        SENTRY_CRONS_ENABLED: "true",
        NEWSLETTER_DIGEST_ENABLED: "true",
        BOOKINGS_SELF_SIGNUP_ENABLED: "true",
        EVENTS_TURNSTILE_ENABLED: "true",
        AUTH_PRIVILEGED_MFA_MODE: "enforce",
        AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify([
          `${Buffer.alloc(32, 3).toString("base64url")}=`,
        ]),
        TELEMETRY_WORKER_HEARTBEAT_URL:
          "https://uptime.betterstack.com/api/v1/heartbeat/test-only",
        CAP_SIGNING_CERT:
          "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----",
        CAP_SIGNING_KEY:
          "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----",
      });
      execFileSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        { env }
      );
      const model = JSON.parse(
        execFileSync(
          "docker",
          [
            "compose",
            "--env-file",
            config,
            "--env-file",
            destination,
            "-f",
            "infra/docker/docker-compose.deploy.yml",
            "config",
            "--format",
            "json",
          ],
          {
            env: { PATH: process.env.PATH, HOME: process.env.HOME },
            encoding: "utf8",
          }
        )
      );
      for (const service of ["api", "worker", "prestart"]) {
        assert.equal(
          model.services[service].environment.AUTH_PRIVILEGED_MFA_MODE,
          "enforce"
        );
        assert.deepEqual(
          JSON.parse(
            model.services[service].environment.AUTH_TOTP_ENCRYPTION_KEYS
          ),
          JSON.parse(env.AUTH_TOTP_ENCRYPTION_KEYS)
        );
      }
      for (const [name, service] of Object.entries(model.services)) {
        if (name.startsWith("web-"))
          assert.equal(
            service.environment.AUTH_TOTP_ENCRYPTION_KEYS,
            undefined
          );
      }
      const cms = model.services["web-cms"];
      const events = model.services["web-events"].environment;
      assert.equal(
        model.services.api.environment.API_BASE_URL,
        {
          staging: "https://api.staging.barrels.gd",
          production: "https://api.barrels.gd",
        }[deploymentEnvironment]
      );
      assert.equal(
        model.services.worker.environment.API_BASE_URL,
        model.services.api.environment.API_BASE_URL
      );
      assert.equal(events.AUTH_API_URL, "http://api:8000");
      assert.equal(events.AUTH_API_V1_STR, "/api/v1");
      // Events lives in the main database (ADR-0003): no separate database.
      assert.equal(
        model.services.api.environment.EVENTS_DATABASE_URL,
        undefined
      );
      assert.equal(
        model.services.prestart.environment.EVENTS_DATABASE_URL,
        undefined
      );
      assert.equal(model.services.db.environment.EVENTS_DB_PASSWORD, undefined);
      assert.equal(cms.environment.CMS_MEDIA_DIR, "/app/media");
      assert.ok(
        cms.volumes.some(
          (volume) =>
            volume.type === "volume" &&
            volume.source === "cms-media" &&
            volume.target === "/app/media"
        )
      );
      assert.ok(model.volumes["cms-media"]);
      const api = model.services.api.environment;
      assert.equal(api.CAP_SIGNING_CERT, env.CAP_SIGNING_CERT);
      assert.equal(
        api.BILLING_STRIPE_SECRET_KEY,
        env.BILLING_STRIPE_SECRET_KEY
      );
      assert.equal(
        api.BILLING_STRIPE_PRICES,
        '{"bookings-monthly:XCD":"price_fixture"}'
      );
      assert.equal(
        api.BILLING_STRIPE_LIVE_ENABLED,
        deploymentEnvironment === "staging" ? "false" : "true"
      );
      // The worker runs the Bookings seat sync (#2898) and gets exactly the billing
      // variables it needs: key, prices, live switch and the seat-sync switch.
      const worker = model.services.worker.environment;
      assert.equal(
        worker.BILLING_STRIPE_SECRET_KEY,
        api.BILLING_STRIPE_SECRET_KEY
      );
      assert.equal(worker.BILLING_STRIPE_PRICES, api.BILLING_STRIPE_PRICES);
      // Worker databases and links in reminders and payment confirmations.
      for (const name of [
        "EREGISTER_DATABASE_URL",
        "WXPRODUCTS_DATABASE_URL",
        "WXWATCH_DATABASE_URL",
        "AUTH_FRONTEND_URL",
        "BOOKINGS_APP_URL",
        "EVENTS_APP_URL",
      ]) {
        assert.ok(api[name]);
        assert.ok(worker[name] === api[name], `worker mismatch for ${name}`);
      }
      assert.equal(worker.JANITORIAL_DATABASE_URL, undefined);
      assert.equal(
        worker.BILLING_STRIPE_LIVE_ENABLED,
        api.BILLING_STRIPE_LIVE_ENABLED
      );
      // Not rendered by render-env.py yet, so off in every deploy.
      assert.equal(worker.BILLING_SEAT_SYNC_ENABLED, "false");
      assert.deepEqual(
        Object.keys(worker)
          .filter((name) => name.startsWith("BILLING_"))
          .sort(),
        [
          "BILLING_SEAT_SYNC_ENABLED",
          "BILLING_STRIPE_LIVE_ENABLED",
          "BILLING_STRIPE_PRICES",
          "BILLING_STRIPE_SECRET_KEY",
        ]
      );
      assert.equal(
        api.SENTRY_DSN,
        env[`SENTRY_DSN_${deploymentEnvironment.toUpperCase()}`]
      );
      // Admin reports to the same environment's shared Sentry project.
      assert.equal(
        model.services["web-admin"].environment.NEXT_PUBLIC_SENTRY_DSN,
        env[`SENTRY_DSN_${deploymentEnvironment.toUpperCase()}`]
      );
      assert.equal(api.REDIS_URL, "redis://redis:6379/0");
      assert.equal(api.EMAIL_RENDER_URL, "http://web-auth:3000");
      const baseDomain =
        deploymentEnvironment === "staging"
          ? "staging.barrels.gd"
          : "barrels.gd";
      for (const service of [api, model.services.worker.environment]) {
        assert.equal(service.RESEND_API_KEY, env.RESEND_API_KEY);
        assert.equal(service.EMAILS_FROM_EMAIL, "noreply@barrels.gd");
        assert.equal(service.EMAIL_RENDER_URL, "http://web-auth:3000");
        assert.equal(service.EMAIL_RENDER_SECRET, env.EMAIL_RENDER_SECRET);
        assert.equal(
          service.NOTIFICATIONS_WEB_BASE_URL,
          `https://gms.${baseDomain}`
        );
        assert.equal(
          service.NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS,
          deploymentEnvironment === "staging" ? "barrels.gd" : ""
        );
      }
      for (const [key, subdomain] of Object.entries({
        DOCS_APP_URL: "docs",
        GMS_APP_URL: "weather",
        SIGNAL_APP_URL: "signal",
        MBIA_APP_URL: "mbia",
        EVENTS_APP_URL: "events",
      })) {
        assert.equal(
          model.services["web-auth"].environment[key],
          `https://${subdomain}.${baseDomain}`
        );
      }
      // Admin host move (docs/deployment.md): admin.* is the Barrels console and
      // gms.* the GMS/GAA portal in both environments.
      const suffix = deploymentEnvironment === "staging" ? "-staging" : "";
      const portalUrl = `https://gms.${baseDomain}`;
      assert.equal(
        model.services["web-auth"].environment.ADMIN_APP_URL,
        portalUrl
      );
      assert.equal(
        model.services["web-auth"].environment.BARRELS_ADMIN_APP_URL,
        `https://admin.${baseDomain}`
      );
      assert.equal(api.GAA_ADMIN_APP_URL, portalUrl);
      assert.equal(api.BARRELS_ADMIN_APP_URL, `https://admin.${baseDomain}`);
      // HR and Operations desks (#4265): URLs always set, secrets optional.
      assert.equal(api.HR_APP_URL, `https://hr.${baseDomain}`);
      assert.equal(api.OPS_APP_URL, `https://ops.${baseDomain}`);
      assert.equal(typeof api.HR_SSO_CLIENT_SECRET, "string");
      assert.equal(typeof api.OPS_SSO_CLIENT_SECRET, "string");
      assert.equal(
        model.services["web-gmsadmin"].environment.HR_APP_URL,
        `https://hr.${baseDomain}`
      );
      // The worker sends notification emails and drops a link to an app it
      // does not know, so it needs the HR origin too.
      assert.equal(
        model.services.worker.environment.HR_APP_URL,
        `https://hr.${baseDomain}`
      );
      assert.equal(
        model.services.worker.environment.OPS_APP_URL,
        `https://ops.${baseDomain}`
      );
      assert.equal(
        api.BARRELS_ADMIN_SSO_CLIENT_SECRET,
        model.services["web-admin"].environment.BARRELS_ADMIN_SSO_CLIENT_SECRET
      );
      const adminLabels = model.services["web-admin"].labels;
      const portalLabels = model.services["web-gmsadmin"].labels;
      assert.equal(
        adminLabels[`traefik.http.routers.web-barrels-admin${suffix}.rule`],
        `Host(\`admin.${baseDomain}\`)`
      );
      assert.equal(
        adminLabels[
          `traefik.http.services.web-barrels-admin${suffix}.loadbalancer.server.port`
        ],
        "3012"
      );
      assert.equal(
        portalLabels[`traefik.http.routers.web-gms-portal${suffix}.rule`],
        `Host(\`gms.${baseDomain}\`)`
      );
      assert.equal(
        model.services.worker.environment.SENTRY_DSN,
        api.SENTRY_DSN
      );
      assert.equal(model.services.worker.environment.TELEMETRY_ENABLED, "true");
      assert.equal(
        model.services.worker.environment.SENTRY_CRONS_ENABLED,
        "true"
      );
      // Daily climate newsletter (ADR-0052): the switch reaches the worker, which
      // runs the 07:30 job, and nothing else; both read the CMS posts feed inside
      // the network, and the list's links go to the weather site.
      assert.equal(
        model.services.worker.environment.NEWSLETTER_DIGEST_ENABLED,
        "true"
      );
      for (const [name, service] of Object.entries(model.services)) {
        if (name !== "worker")
          assert.equal(
            service.environment?.NEWSLETTER_DIGEST_ENABLED,
            undefined,
            name
          );
      }
      // The Events claim bot check is an API route: only the api service reads it,
      // and the events site gets the public site key its widget needs.
      assert.equal(
        model.services.api.environment.EVENTS_TURNSTILE_ENABLED,
        "true"
      );
      for (const [name, service] of Object.entries(model.services)) {
        if (name !== "api")
          assert.equal(
            service.environment?.EVENTS_TURNSTILE_ENABLED,
            undefined,
            name
          );
      }
      assert.ok(
        "NEXT_PUBLIC_TURNSTILE_SITE_KEY" in
          model.services["web-events"].environment
      );
      // Business self sign-up is an API route: only the api service reads it.
      assert.equal(
        model.services.api.environment.BOOKINGS_SELF_SIGNUP_ENABLED,
        "true"
      );
      for (const [name, service] of Object.entries(model.services)) {
        if (name !== "api")
          assert.equal(
            service.environment?.BOOKINGS_SELF_SIGNUP_ENABLED,
            undefined,
            name
          );
      }
      for (const service of [api, model.services.worker.environment]) {
        assert.equal(
          service.NEWSLETTER_POSTS_FEED_URL,
          "http://web-cms:3006/api/public/newsletter"
        );
        assert.equal(
          JSON.parse(service.SUBSCRIPTIONS_SITE_URLS)["gms-newsletter"],
          `https://weather.${baseDomain}`
        );
      }
      assert.equal(
        model.services.worker.environment.TELEMETRY_WORKER_HEARTBEAT_URL,
        env.TELEMETRY_WORKER_HEARTBEAT_URL
      );
      assert.equal(
        model.services["web-gms"].environment.CAP_API_URL,
        "http://api:8000"
      );
      assert.equal(
        model.services["web-gms"].environment.WXPRODUCTS_API_URL,
        undefined
      );
      assert.equal(
        model.services["web-auth"].environment.EMAIL_RENDER_SECRET,
        env.EMAIL_RENDER_SECRET
      );
      // PostHog (#2637): the key and host reach the three funnel apps and
      // Signal, whose consent prompt starts PostHog, and nothing else. Weather
      // (web-gms) and MBIA are GAA's and GMS's sites and get no key.
      const posthogServices = [
        "web-account",
        "web-bookings",
        "web-events",
        "web-signal",
      ];
      for (const [name, service] of Object.entries(model.services)) {
        const expectPostHog = posthogServices.includes(name);
        assert.equal(
          service.environment?.NEXT_PUBLIC_POSTHOG_KEY,
          expectPostHog ? env.NEXT_PUBLIC_POSTHOG_KEY : undefined,
          name
        );
        assert.equal(
          service.environment?.NEXT_PUBLIC_POSTHOG_HOST,
          expectPostHog ? env.NEXT_PUBLIC_POSTHOG_HOST : undefined,
          name
        );
      }
      for (const service of ["web-auth", "web-admin", "web-docs", "web-gms"]) {
        assert.equal(
          model.services[service].environment.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
          deploymentEnvironment
        );
        assert.equal(
          model.services[service].environment.BILLING_STRIPE_SECRET_KEY,
          undefined
        );
        assert.equal(
          model.services[service].environment.BILLING_STRIPE_LIVE_ENABLED,
          undefined
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
test("notification recipient policy defaults safely and accepts explicit domains", () => {
  for (const [environment, configured, expected] of [
    ["staging", undefined, "barrels.gd"],
    ["staging", "  ", "barrels.gd"],
    ["production", undefined, ""],
    [
      "staging",
      "Example.test, STAFF.Example.test",
      "example.test,staff.example.test",
    ],
    ["production", "example.test", "example.test"],
  ]) {
    const directory = mkdtempSync(join(tmpdir(), "notification-policy-"));
    try {
      const { env, config, destination } = fixture(directory);
      writeFileSync(
        config,
        readFileSync(config, "utf8").replace(
          "ENVIRONMENT=staging",
          `ENVIRONMENT=${environment}`
        )
      );
      if (configured !== undefined)
        env.NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS = configured;
      execFileSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        { env }
      );
      assert.ok(
        readFileSync(destination, "utf8")
          .split("\n")
          .includes(
            `NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS=${JSON.stringify(expected)}`
          )
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("notification recipient policy rejects malformed domains without echoing them", () => {
  for (const domains of [
    "*",
    "https://example.test",
    "example.test,",
    "example.test\nDO_NOT_ECHO",
    "user@example.test",
  ]) {
    const directory = mkdtempSync(
      join(tmpdir(), "notification-policy-rejected-")
    );
    try {
      const { env, config, destination } = fixture(directory);
      const result = spawnSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        {
          env: { ...env, NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS: domains },
          encoding: "utf8",
        }
      );
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS"));
      assert.equal(result.stderr.includes(domains), false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

const NO_TEST_RECIPIENTS =
  /^::warning title=No test recipients::NON_PRODUCTION_RECIPIENTS is not set/gmu;
const STAGING_SECRET_LINE =
  /^\s+NON_PRODUCTION_RECIPIENTS: \$\{\{ inputs\.environment == 'staging' && secrets\.NON_PRODUCTION_RECIPIENTS \|\| '' \}\}$/u;

test("staging gets the list of test recipients, and production never does", () => {
  for (const [environment, configured, expected] of [
    ["staging", undefined, ""],
    ["staging", " , ", ""],
    [
      "staging",
      " Tester@example.test, other@team.example.test,",
      "Tester@example.test,other@team.example.test",
    ],
    ["production", "tester@example.test", ""],
    // Not even read there, so a mistake cannot stop a production deploy.
    ["production", "not an address", ""],
  ]) {
    const { output, result } = renderFor(environment, {
      NON_PRODUCTION_RECIPIENTS: configured,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "NON_PRODUCTION_RECIPIENTS"),
      `NON_PRODUCTION_RECIPIENTS=${JSON.stringify(expected)}`
    );
  }
});

test("a list of test recipients that is wrong or names a whole domain stops the deploy, unnamed", () => {
  for (const configured of [
    "*",
    "*@example.test",
    "tester@example",
    "tester@example.test; other@example.test",
    "Tester <tester@example.test>",
    "tester@example.test\nDO_NOT_ECHO=1",
    "example.test",
    "@example.test",
    "tester@example.test, Example.test",
  ]) {
    const { result } = renderFor("staging", {
      NON_PRODUCTION_RECIPIENTS: configured,
    });
    assert.notEqual(result.status, 0, configured);
    assert.ok(result.stderr.includes("NON_PRODUCTION_RECIPIENTS"));
    assert.equal(result.stderr.includes(configured), false);
    assert.equal(result.stderr.includes("tester@"), false);
  }
});

test("a deploy of staging without test recipients goes on and says so once", () => {
  for (const [environment, configured, times] of [
    ["staging", undefined, 1],
    ["staging", " , ", 1],
    ["staging", "tester@example.test", 0],
    ["production", undefined, 0],
  ]) {
    const { result } = renderFor(environment, {
      NON_PRODUCTION_RECIPIENTS: configured,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout.match(NO_TEST_RECIPIENTS)?.length ?? 0,
      times,
      `${environment}, ${configured}`
    );
  }
});

test("the workflows pass the test recipients as a secret, and to staging only", () => {
  for (const name of ["deploy", "postgres-major-upgrade"]) {
    const lines = readFileSync(`.github/workflows/${name}.yml`, "utf8")
      .split("\n")
      .filter((line) => line.trim().startsWith("NON_PRODUCTION_RECIPIENTS:"));
    assert.equal(lines.length, 1, name);
    assert.match(lines[0], STAGING_SECRET_LINE);
  }
});

test("app single sign-on secrets must differ per app and are never echoed", () => {
  const directory = mkdtempSync(join(tmpdir(), "sso-secret-shared-"));
  try {
    const { env, config, destination } = fixture(directory);
    const shared = "shared-DO_NOT_ECHO-0123456789abcdefghijklmnop";
    const result = spawnSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      {
        env: {
          ...env,
          GAA_ADMIN_SSO_CLIENT_SECRET: shared,
          BARRELS_ADMIN_SSO_CLIENT_SECRET: shared,
        },
        encoding: "utf8",
      }
    );
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes("different per app"));
    assert.equal(result.stderr.includes("DO_NOT_ECHO"), false);
    const ok = spawnSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      {
        env: {
          ...env,
          BARRELS_ADMIN_SSO_CLIENT_SECRET: `${shared}-different`,
        },
        encoding: "utf8",
      }
    );
    assert.equal(ok.status, 0, ok.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("HR and Ops sign-in secrets must be 32+ characters and differ", () => {
  const directory = mkdtempSync(join(tmpdir(), "sso-hr-ops-"));
  try {
    const { env, config, destination } = fixture(directory);
    const run = (extra) =>
      spawnSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        { env: { ...env, ...extra }, encoding: "utf8" }
      );
    const long = "hr-ops-fixture-0123456789abcdefghijklmnop";
    for (const key of ["HR_SSO_CLIENT_SECRET", "OPS_SSO_CLIENT_SECRET"]) {
      const short = run({ [key]: "too-short" });
      assert.notEqual(short.status, 0);
      assert.ok(short.stderr.includes(key));
      assert.equal(short.stderr.includes("too-short"), false);
    }
    const shared = run({
      HR_SSO_CLIENT_SECRET: long,
      OPS_SSO_CLIENT_SECRET: long,
    });
    assert.notEqual(shared.status, 0);
    assert.ok(shared.stderr.includes("different per app"));
    const ok = run({
      HR_SSO_CLIENT_SECRET: long,
      OPS_SSO_CLIENT_SECRET: `${long}-ops`,
    });
    assert.equal(ok.status, 0, ok.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("partial provider configuration and live Stripe keys in staging fail closed", () => {
  for (const change of [
    { GOOGLE_CLIENT_ID: "fixture" },
    { STORAGE_BUCKET: "fixture" },
    { NEXT_PUBLIC_POSTHOG_HOST: "http://localhost:8000" },
    { SENTRY_DSN: "http://localhost:9000/1" },
    { CAP_SIGNING_KEY: "private-fixture" },
    { EVENTS_SSO_CLIENT_SECRET: "short-DO_NOT_ECHO" },
    {
      BILLING_STRIPE_SECRET_KEY: "sk_live_DO_NOT_ECHO",
      BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
      BILLING_STRIPE_PRICE_ID: "price_fixture",
      BILLING_CHECKOUT_SUCCESS_URL: "https://example.test/success",
      BILLING_CHECKOUT_CANCEL_URL: "https://example.test/cancel",
    },
  ]) {
    const directory = mkdtempSync(join(tmpdir(), "integration-rejected-"));
    try {
      const { env, config, destination } = fixture(directory);
      const result = spawnSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        {
          env: { ...env, ...change },
          encoding: "utf8",
        }
      );
      assert.notEqual(result.status, 0);
      assert.equal(result.stderr.includes("DO_NOT_ECHO"), false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("runtime missing staging Sentry never selects production", () => {
  const directory = mkdtempSync(join(tmpdir(), "sentry-isolation-"));
  try {
    const { env, config, destination } = fixture(directory);
    env.SENTRY_DSN_STAGING = undefined;
    env.SENTRY_DSN_PRODUCTION = "https://prod@example.test/2";
    execFileSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env }
    );
    const rendered = readFileSync(destination, "utf8");
    assert.ok(rendered.includes('SENTRY_DSN_API=""'));
    assert.ok(rendered.includes('SENTRY_DSN_WORKER=""'));
    assert.equal(rendered.includes("https://prod@example.test/2"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("privileged MFA runtime defaults safely and carries a separate rotation key list", () => {
  const directory = mkdtempSync(join(tmpdir(), "delivery-mfa-"));
  try {
    const { env, config, destination } = fixture(directory);
    execFileSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env }
    );
    assert.ok(
      readFileSync(destination, "utf8").includes(
        'AUTH_PRIVILEGED_MFA_MODE="disabled"'
      )
    );
    assert.ok(
      readFileSync(destination, "utf8").includes(
        'AUTH_TOTP_ENCRYPTION_KEYS="[]"'
      )
    );
    const keys = [
      `${Buffer.alloc(32, 1).toString("base64url")}=`,
      `${Buffer.alloc(32, 2).toString("base64url")}=`,
    ];
    const encryptedDestination = join(directory, "encrypted-runtime.txt");
    execFileSync(
      "python3",
      ["scripts/production/render-env.py", config, encryptedDestination],
      {
        env: {
          ...env,
          AUTH_PRIVILEGED_MFA_MODE: "enforce",
          AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify(keys),
        },
      }
    );
    const output = readFileSync(encryptedDestination, "utf8");
    const keyLine = output
      .split("\n")
      .find((line) => line.startsWith("AUTH_TOTP_ENCRYPTION_KEYS="));
    assert.deepEqual(
      JSON.parse(
        JSON.parse(keyLine.slice("AUTH_TOTP_ENCRYPTION_KEYS=".length))
      ),
      keys
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("privileged MFA rejects invalid mode, missing keys and malformed key arrays without exposing values", () => {
  for (const change of [
    { AUTH_PRIVILEGED_MFA_MODE: "DO-NOT-ECHO" },
    { AUTH_PRIVILEGED_MFA_MODE: "enforce", AUTH_TOTP_ENCRYPTION_KEYS: "[]" },
    { AUTH_TOTP_ENCRYPTION_KEYS: "DO-NOT-ECHO" },
    { AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify(["DO-NOT-ECHO"]) },
    { AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify([123]) },
    { AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify("DO-NOT-ECHO") },
  ]) {
    const directory = mkdtempSync(join(tmpdir(), "delivery-mfa-invalid-"));
    try {
      const { env, config, destination } = fixture(directory);
      const result = spawnSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        { env: { ...env, ...change }, encoding: "utf8" }
      );
      assert.notEqual(result.status, 0);
      assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

function render(change = {}) {
  const directory = mkdtempSync(join(tmpdir(), "delivery-org-keys-"));
  try {
    const { env, config, destination } = fixture(directory);
    const result = spawnSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env: { ...env, ...change }, encoding: "utf8" }
    );
    return {
      result,
      output: result.status === 0 ? readFileSync(destination, "utf8") : "",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const ORG_KEYS_NAME = /ORG_SECRET_ENCRYPTION_KEYS/u;
const WX_SERVICE_SPLIT = /\n {2}(?=[a-z0-9-]+:\n)/u;
const WX_OWNER_URL = /WXPRODUCTS_DATABASE_URL: \$\{WXPRODUCTS_DB_URL:\?/u;
const WX_RUNTIME_URL =
  /WXPRODUCTS_DATABASE_URL: \$\{WXPRODUCTS_RUNTIME_DB_URL:\?/u;
const WX_GRANT_MOUNT =
  /grant-wxproducts-runtime\.sh:\/opt\/grenmet\/grant-wxproducts-runtime\.sh:ro/u;
const WX_GRANT_CALL = /grant-wxproducts-runtime\.sh/u;
const GENERATED_LINE = (output, name) =>
  output.split("\n").find((line) => line.startsWith(`${name}=`));

test("organisation secret keys render as a JSON array and default to empty", () => {
  const keys = [
    `${Buffer.alloc(32, 7).toString("base64url")}=`,
    `${Buffer.alloc(32, 8).toString("base64url")}=`,
  ];
  const withKeys = render({ ORG_SECRET_ENCRYPTION_KEYS: JSON.stringify(keys) });
  assert.equal(withKeys.result.status, 0, withKeys.result.stderr);
  assert.deepEqual(
    JSON.parse(
      JSON.parse(
        GENERATED_LINE(withKeys.output, "ORG_SECRET_ENCRYPTION_KEYS").slice(
          "ORG_SECRET_ENCRYPTION_KEYS=".length
        )
      )
    ),
    keys
  );
  const without = render();
  assert.equal(without.result.status, 0, without.result.stderr);
  assert.equal(
    GENERATED_LINE(without.output, "ORG_SECRET_ENCRYPTION_KEYS"),
    'ORG_SECRET_ENCRYPTION_KEYS="[]"'
  );
});

test("malformed organisation secret keys are rejected without echoing values", () => {
  for (const value of [
    "DO-NOT-ECHO",
    JSON.stringify(["DO-NOT-ECHO"]),
    JSON.stringify([123]),
    JSON.stringify("DO-NOT-ECHO"),
  ]) {
    const { result } = render({ ORG_SECRET_ENCRYPTION_KEYS: value });
    assert.notEqual(result.status, 0, value);
    assert.match(result.stderr, ORG_KEYS_NAME);
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("the payments Stripe key must be a test key and is otherwise optional", () => {
  const live = render({ PAYMENTS_STRIPE_SECRET_KEY: "sk_live_DO-NOT-ECHO" });
  assert.notEqual(live.result.status, 0);
  assert.equal(live.result.stderr.includes("DO-NOT-ECHO"), false);
  const restricted = render({
    PAYMENTS_STRIPE_SECRET_KEY: "rk_test_DO-NOT-ECHO",
  });
  assert.notEqual(restricted.result.status, 0);
  assert.equal(restricted.result.stderr.includes("DO-NOT-ECHO"), false);

  const test_ = render({
    PAYMENTS_STRIPE_SECRET_KEY: "sk_test_fixture",
    PAYMENTS_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
    PAYMENTS_STRIPE_SUCCESS_URL: "https://auth.example.test/?paid=1",
    PAYMENTS_STRIPE_CANCEL_URL: "https://auth.example.test/?paid=0",
  });
  assert.equal(test_.result.status, 0, test_.result.stderr);
  assert.equal(
    GENERATED_LINE(test_.output, "PAYMENTS_STRIPE_SECRET_KEY"),
    'PAYMENTS_STRIPE_SECRET_KEY="sk_test_fixture"'
  );
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "PAYMENTS_STRIPE_SECRET_KEY"),
    'PAYMENTS_STRIPE_SECRET_KEY=""'
  );
});

test("the payments Stripe settings are set together and return over https", () => {
  const full = {
    PAYMENTS_STRIPE_SECRET_KEY: "sk_test_fixture",
    PAYMENTS_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
    PAYMENTS_STRIPE_SUCCESS_URL: "https://auth.example.test/?paid=1",
    PAYMENTS_STRIPE_CANCEL_URL: "https://auth.example.test/?paid=0",
  };
  for (const name of Object.keys(full)) {
    const { [name]: _omitted, ...partial } = full;
    const half = render(partial);
    assert.notEqual(half.result.status, 0, `${name} missing`);
    assert.ok(half.result.stderr.includes("set together"));
    assert.ok(half.result.stderr.includes(name), name);
    assert.equal(half.result.stderr.includes("sk_test_fixture"), false);
  }
  for (const name of [
    "PAYMENTS_STRIPE_SUCCESS_URL",
    "PAYMENTS_STRIPE_CANCEL_URL",
  ]) {
    const insecure = render({ ...full, [name]: "http://auth.example.test/" });
    assert.notEqual(insecure.result.status, 0, name);
    assert.ok(insecure.result.stderr.includes("https"));
  }
});

test("app subscription Stripe settings need the key, webhook secret and price map together", () => {
  const full = {
    BILLING_STRIPE_SECRET_KEY: "sk_test_fixture",
    BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
    BILLING_STRIPE_PRICES: '{ "bookings-monthly:XCD": "price_fixture" }',
  };
  const ok = render(full);
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.equal(
    GENERATED_LINE(ok.output, "BILLING_STRIPE_PRICES"),
    'BILLING_STRIPE_PRICES="{\\"bookings-monthly:XCD\\":\\"price_fixture\\"}"'
  );
  for (const name of Object.keys(full)) {
    const { [name]: _omitted, ...partial } = full;
    const half = render(partial);
    assert.notEqual(half.result.status, 0, `${name} missing`);
    assert.equal(half.result.stderr.includes("sk_test_fixture"), false);
  }
  for (const prices of [
    "not json",
    "[]",
    "{}",
    '{"bookings-monthly:XCD": "sk_test_DO-NOT-ECHO"}',
    '{"Bookings Monthly": "price_fixture"}',
  ]) {
    const bad = render({ ...full, BILLING_STRIPE_PRICES: prices });
    assert.notEqual(bad.result.status, 0, prices);
    assert.equal(bad.result.stderr.includes("DO-NOT-ECHO"), false);
  }
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "BILLING_STRIPE_PRICES"),
    'BILLING_STRIPE_PRICES=""'
  );
});

test("the deploy workflow and compose file pass the new variables to the API and worker", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  for (const name of [
    "ORG_SECRET_ENCRYPTION_KEYS",
    "PAYMENTS_STRIPE_SECRET_KEY",
    "PAYMENTS_STRIPE_WEBHOOK_SECRET",
    "PAYMENTS_STRIPE_SUCCESS_URL",
    "PAYMENTS_STRIPE_CANCEL_URL",
  ]) {
    assert.ok(workflow.includes(`${name}: \${{`), `${name} in deploy.yml`);
    assert.ok(compose.includes(`${name}: \${${name}`), `${name} in compose`);
  }
  // Secrets come from GitHub secrets, plain settings from variables.
  assert.ok(workflow.includes("secrets.ORG_SECRET_ENCRYPTION_KEYS"));
  assert.ok(workflow.includes("secrets.PAYMENTS_STRIPE_SECRET_KEY"));
  assert.ok(workflow.includes("vars.PAYMENTS_STRIPE_SUCCESS_URL"));
  // The web apps never receive them.
  assert.equal(
    compose
      .split("\n")
      .filter((line) => line.includes("ORG_SECRET_ENCRYPTION_KEYS:")).length,
    4
  );
});

const BILLING_SECRETS = (key) => ({
  BILLING_STRIPE_SECRET_KEY: key,
  BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
  BILLING_STRIPE_PRICES: '{"bookings-monthly:XCD": "price_fixture"}',
});

test("production without billing secrets still renders with the live switch off", () => {
  for (const value of [undefined, "", "false"]) {
    const { result, output } = renderFor("production", {
      BILLING_STRIPE_LIVE_ENABLED: value,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "BILLING_STRIPE_LIVE_ENABLED"),
      'BILLING_STRIPE_LIVE_ENABLED="false"',
      String(value)
    );
    assert.equal(
      GENERATED_LINE(output, "BILLING_STRIPE_SECRET_KEY"),
      'BILLING_STRIPE_SECRET_KEY=""'
    );
  }
});

test("the live switch with a live key renders true in production, in any case", () => {
  for (const value of ["true", "True", "TRUE"]) {
    const { result, output } = renderFor("production", {
      ...BILLING_SECRETS("sk_live_fixture"),
      BILLING_STRIPE_LIVE_ENABLED: value,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "BILLING_STRIPE_LIVE_ENABLED"),
      'BILLING_STRIPE_LIVE_ENABLED="true"',
      value
    );
  }
});

test("the live switch refuses anything but true or false", () => {
  for (const value of ["yes", "1", "on", " true", "DO-NOT-ECHO"]) {
    const { result } = renderFor("production", {
      ...BILLING_SECRETS("sk_live_DO-NOT-ECHO"),
      BILLING_STRIPE_LIVE_ENABLED: value,
    });
    assert.notEqual(result.status, 0, value);
    assert.ok(
      result.stderr.includes(
        "BILLING_STRIPE_LIVE_ENABLED must be true or false"
      ),
      result.stderr
    );
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("production refuses the live switch on without a live key", () => {
  for (const change of [{}, BILLING_SECRETS("sk_test_DO-NOT-ECHO")]) {
    const { result } = renderFor("production", {
      ...change,
      BILLING_STRIPE_LIVE_ENABLED: "true",
    });
    assert.notEqual(result.status, 0);
    assert.ok(
      result.stderr.includes("must be a live key (sk_live_)"),
      result.stderr
    );
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("production with a live key and the switch off renders off and warns (rollback)", () => {
  for (const value of [undefined, "", "false", "FALSE"]) {
    const { result, output } = renderFor("production", {
      ...BILLING_SECRETS("sk_live_DO-NOT-ECHO"),
      BILLING_STRIPE_LIVE_ENABLED: value,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "BILLING_STRIPE_LIVE_ENABLED"),
      'BILLING_STRIPE_LIVE_ENABLED="false"',
      String(value)
    );
    assert.ok(
      result.stderr.includes(
        "live key present but live switch off: billing will refuse the key; checkout answers 503"
      ),
      result.stderr
    );
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("production without a live key or with the switch on does not warn", () => {
  for (const change of [
    {},
    {
      ...BILLING_SECRETS("sk_live_fixture"),
      BILLING_STRIPE_LIVE_ENABLED: "true",
    },
  ]) {
    const { result } = renderFor("production", change);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr.includes("live switch off"), false);
  }
});

test("staging keeps test keys and refuses the live switch on", () => {
  const ok = renderFor("staging", {
    ...BILLING_SECRETS("sk_test_fixture"),
    BILLING_STRIPE_LIVE_ENABLED: "false",
  });
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.equal(
    GENERATED_LINE(ok.output, "BILLING_STRIPE_LIVE_ENABLED"),
    'BILLING_STRIPE_LIVE_ENABLED="false"'
  );
  for (const key of ["sk_test_fixture", "sk_live_DO-NOT-ECHO"]) {
    const { result } = renderFor("staging", {
      ...BILLING_SECRETS(key),
      BILLING_STRIPE_LIVE_ENABLED: "true",
    });
    assert.notEqual(result.status, 0, key);
    assert.ok(
      result.stderr.includes("must be false outside production"),
      result.stderr
    );
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
  const live = renderFor("staging", BILLING_SECRETS("sk_live_DO-NOT-ECHO"));
  assert.notEqual(live.result.status, 0);
  assert.ok(
    live.result.stderr.includes("must match the deployment environment"),
    live.result.stderr
  );
});

test("deploy.yml and compose pass the live switch to the API and the seat-sync worker only, off by default", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, BILLING_LIVE_FROM_VARS);
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  // api and worker (the worker runs the seat sync, #2898); no web service.
  assert.equal(compose.match(BILLING_LIVE_IN_COMPOSE)?.length, 2);
});

const RENDERED_SECRET = /^TRUSTED_WEB_SECRET=".{32,}"$/mu;
const WORKFLOW_PASS =
  /TRUSTED_WEB_SECRET: \$\{\{ secrets\.TRUSTED_WEB_SECRET \}\}/u;
const NAMED_SECRET = /TRUSTED_WEB_SECRET/u;
const SERVICE_START = /\n(?= {2}[a-z-]+:\n)/u;

function renderWith(change) {
  const directory = mkdtempSync(join(tmpdir(), "trusted-web-secret-"));
  try {
    const { env, config, destination } = fixture(directory);
    const result = spawnSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env: { ...env, ...change }, encoding: "utf8" }
    );
    return {
      result,
      rendered: result.status === 0 ? readFileSync(destination, "utf8") : "",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function renderFor(environment, change = {}) {
  const directory = mkdtempSync(join(tmpdir(), "delivery-edge-auth-"));
  try {
    const { env, config, destination } = fixture(directory);
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        "ENVIRONMENT=staging",
        `ENVIRONMENT=${environment}`
      )
    );
    const result = spawnSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env: { ...env, ...change }, encoding: "utf8" }
    );
    return {
      result,
      output: result.status === 0 ? readFileSync(destination, "utf8") : "",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("staging requires Adminer's basic-auth user list and escapes it for Compose", () => {
  const rendered = renderFor("staging");
  assert.equal(rendered.result.status, 0, rendered.result.stderr);
  // `$` is doubled so Compose passes the bcrypt hash through literally.
  assert.equal(
    GENERATED_LINE(rendered.output, "ADMINER_BASIC_AUTH_USERS"),
    `ADMINER_BASIC_AUTH_USERS="${HTPASSWD_ENTRY("dba").replaceAll("$", "$$$$")}"`
  );
  // Staging web access is a Cloudflare Access gate: no staging password list.
  assert.equal(rendered.output.includes("STAGING_BASIC_AUTH_USERS"), false);
  const missing = renderFor("staging", { ADMINER_BASIC_AUTH_USERS: "" });
  assert.notEqual(missing.result.status, 0);
  assert.ok(missing.result.stderr.includes("ADMINER_BASIC_AUTH_USERS"));
  const several = renderFor("staging", {
    ADMINER_BASIC_AUTH_USERS: `${HTPASSWD_ENTRY("a")},${HTPASSWD_ENTRY("b")}`,
  });
  assert.equal(several.result.status, 0, several.result.stderr);
});

test("basic-auth user lists must be bcrypt htpasswd lines and are never echoed", () => {
  for (const value of [
    "DO-NOT-ECHO:plaintext",
    "DO-NOT-ECHO",
    `${HTPASSWD_ENTRY("ok")},DO-NOT-ECHO:$apr1$abc`,
    // Already-doubled dollars: render-env does the Compose escaping itself.
    `DO-NOT-ECHO:$$2y$$05$$${"a".repeat(53)}`,
  ]) {
    const { result } = renderFor("staging", {
      ADMINER_BASIC_AUTH_USERS: value,
    });
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("production never receives the staging basic-auth user list", () => {
  const rendered = renderFor("production", {
    ADMINER_BASIC_AUTH_USERS: HTPASSWD_ENTRY("dba"),
  });
  assert.equal(rendered.result.status, 0, rendered.result.stderr);
  assert.equal(
    GENERATED_LINE(rendered.output, "ADMINER_BASIC_AUTH_USERS"),
    'ADMINER_BASIC_AUTH_USERS=""'
  );
  const unset = renderFor("production", { ADMINER_BASIC_AUTH_USERS: "" });
  assert.equal(unset.result.status, 0, unset.result.stderr);
});

test("TRUSTED_WEB_SECRET is required, at least 32 characters and distinct, without echoing it", () => {
  const ok = renderWith({});
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.match(ok.rendered, RENDERED_SECRET);
  for (const change of [
    { TRUSTED_WEB_SECRET: "" },
    { TRUSTED_WEB_SECRET: "short-DO_NOT_ECHO" },
    {
      TRUSTED_WEB_SECRET:
        "test-only-configuration-value-32-characters-SECRET_KEY",
    },
    {
      TRUSTED_WEB_SECRET:
        "test-only-configuration-value-32-characters-CMS_SSO_CLIENT_SECRET",
    },
  ]) {
    const { result } = renderWith(change);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, NAMED_SECRET);
    assert.equal(result.stderr.includes("DO_NOT_ECHO"), false);
    assert.equal(result.stderr.includes("test-only-configuration"), false);
  }
});

test("EMAIL_HASH_PEPPER is required, so the deploy stops before the API refuses to start", () => {
  const ok = renderWith({});
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.match(ok.rendered, PEPPER_RENDERED);
  const { result } = renderWith({ EMAIL_HASH_PEPPER: "" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, PEPPER_REQUIRED);
});

test("independent secrets must not share a value, and the error never echoes it", () => {
  const shared = "shared-DO_NOT_ECHO-0123456789abcdefghijklmnop";
  const fernet = `${Buffer.alloc(32, 7).toString("base64url")}=`;
  const ok = renderWith({
    CMS_DISTRIBUTION_SECRET: `${shared}-cms`,
    AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify([fernet]),
    ORG_SECRET_ENCRYPTION_KEYS: JSON.stringify([
      `${Buffer.alloc(32, 9).toString("base64url")}=`,
    ]),
  });
  assert.equal(ok.result.status, 0, ok.result.stderr);
  for (const [change, named] of [
    [{ PAYLOAD_SECRET: shared, SECRET_KEY: shared }, "PAYLOAD_SECRET"],
    [{ EMAIL_HASH_PEPPER: shared, SECRET_KEY: shared }, "EMAIL_HASH_PEPPER"],
    [
      { EMAIL_HASH_PEPPER: shared, PAYLOAD_SECRET: shared },
      "EMAIL_HASH_PEPPER",
    ],
    [
      { CMS_DISTRIBUTION_SECRET: shared, PAYLOAD_SECRET: shared },
      "CMS_DISTRIBUTION_SECRET",
    ],
    [
      { WXWATCH_INGEST_TOKEN: shared, MONITORING_PROBE_TOKEN: shared },
      "MONITORING_PROBE_TOKEN",
    ],
    [
      { WXWATCH_INGEST_TOKEN: shared, WXWATCH_RECEIVER_TOKEN: shared },
      "WXWATCH_RECEIVER_TOKEN",
    ],
    [
      { PAYLOAD_SECRET: shared, CMS_SSO_CLIENT_SECRET: shared },
      "CMS_SSO_CLIENT_SECRET",
    ],
    [
      {
        AUTH_TOTP_ENCRYPTION_KEYS: JSON.stringify([fernet]),
        ORG_SECRET_ENCRYPTION_KEYS: JSON.stringify([fernet]),
      },
      "ORG_SECRET_ENCRYPTION_KEYS",
    ],
    [
      { PAYSLIP_HMAC_KEYS: `k1:${shared}`, SECRET_KEY: shared },
      "PAYSLIP_HMAC_KEYS",
    ],
    [
      { EVENTS_SCAN_SIGNING_KEY: shared, SECRET_KEY: shared },
      "EVENTS_SCAN_SIGNING_KEY",
    ],
  ]) {
    const { result } = renderWith(change);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(named), result.stderr);
    assert.ok(result.stderr.includes("must differ"), result.stderr);
    assert.equal(result.stderr.includes("DO_NOT_ECHO"), false);
    assert.equal(result.stderr.includes(fernet), false);
  }
});

test("TRUSTED_WEB_SECRET reaches the API and the visitor-forwarding web hosts only, from deploy.yml", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  assert.ok(WORKFLOW_PASS.test(workflow));
  const services = compose.split(SERVICE_START);
  const holders = services
    .filter((block) =>
      block.includes("TRUSTED_WEB_SECRET: ${TRUSTED_WEB_SECRET")
    )
    .map((block) => block.trim().split(":")[0]);
  assert.deepEqual(holders, [
    "api",
    "web-gms",
    "web-mbia",
    "web-events",
    "web-bookings",
  ]);
});

test("the Meta page settings render empty by default and must be numbers", () => {
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "META_PAGE_ACCESS_TOKEN"),
    'META_PAGE_ACCESS_TOKEN=""'
  );

  const set = render({
    META_PAGE_ID: "1234567890",
    META_INSTAGRAM_ACCOUNT_ID: "17841400000001",
    META_PAGE_ACCESS_TOKEN: "EAAB-DO-NOT-ECHO-fixture",
  });
  assert.equal(set.result.status, 0, set.result.stderr);
  assert.equal(
    GENERATED_LINE(set.output, "META_PAGE_ID"),
    'META_PAGE_ID="1234567890"'
  );
  assert.equal(
    GENERATED_LINE(set.output, "META_INSTAGRAM_ACCOUNT_ID"),
    'META_INSTAGRAM_ACCOUNT_ID="17841400000001"'
  );

  for (const bad of [
    { META_PAGE_ID: "page-one" },
    { META_INSTAGRAM_ACCOUNT_ID: "1234 5678" },
  ]) {
    const refused = render(bad);
    assert.notEqual(refused.result.status, 0, JSON.stringify(bad));
    assert.ok(refused.result.stderr.includes("numbers only"));
    assert.equal(refused.result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("the deploy workflow and compose pass the Meta settings to the worker only", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  // GitHub and Compose placeholders start with a dollar sign. Built from a constant
  // so the linter does not read the test strings as template placeholders.
  const DOLLAR = "$";
  assert.ok(
    workflow.includes(
      `META_PAGE_ACCESS_TOKEN: ${DOLLAR}{{ secrets.META_PAGE_ACCESS_TOKEN }}`
    )
  );
  assert.ok(
    workflow.includes(`META_PAGE_ID: ${DOLLAR}{{ vars.META_PAGE_ID }}`)
  );
  assert.ok(
    workflow.includes(
      `META_INSTAGRAM_ACCOUNT_ID: ${DOLLAR}{{ vars.META_INSTAGRAM_ACCOUNT_ID }}`
    )
  );
  // Only the worker posts. The token is in one service's environment, not two.
  assert.equal(
    compose
      .split("\n")
      .filter((line) => line.includes("META_PAGE_ACCESS_TOKEN:")).length,
    1
  );
  assert.ok(
    compose.includes(
      `META_PAGE_ACCESS_TOKEN: ${DOLLAR}{META_PAGE_ACCESS_TOKEN:-}`
    )
  );
});

test("the approved social hosts render empty by default and reach the API only", () => {
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "SOCIAL_LINK_HOSTS"),
    'SOCIAL_LINK_HOSTS=""'
  );
  const set = render({
    SOCIAL_LINK_HOSTS: "gms.example.org",
    SOCIAL_IMAGE_HOSTS: "media.example.org",
  });
  assert.equal(set.result.status, 0, set.result.stderr);
  assert.equal(
    GENERATED_LINK_LINE(set.output),
    'SOCIAL_LINK_HOSTS="gms.example.org"'
  );

  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const DOLLAR = "$";
  assert.ok(
    workflow.includes(
      `SOCIAL_LINK_HOSTS: ${DOLLAR}{{ vars.SOCIAL_LINK_HOSTS }}`
    )
  );
  // The hosts are read by the API only: one service's environment, not the worker.
  assert.equal(
    compose.split("\n").filter((line) => line.includes("SOCIAL_LINK_HOSTS:"))
      .length,
    1
  );
});

const GENERATED_LINK_LINE = (output) =>
  GENERATED_LINE(output, "SOCIAL_LINK_HOSTS");

test("CMS_DISTRIBUTION_SECRET renders empty by default, needs 32 characters, and comes from a secret", () => {
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "CMS_DISTRIBUTION_SECRET"),
    'CMS_DISTRIBUTION_SECRET=""'
  );

  const value = `distribution-fixture-${"x".repeat(20)}`;
  const set = render({ CMS_DISTRIBUTION_SECRET: value });
  assert.equal(set.result.status, 0, set.result.stderr);
  assert.equal(
    GENERATED_LINE(set.output, "CMS_DISTRIBUTION_SECRET"),
    `CMS_DISTRIBUTION_SECRET="${value}"`
  );

  const short = render({ CMS_DISTRIBUTION_SECRET: "short-DO-NOT-ECHO" });
  assert.notEqual(short.result.status, 0);
  assert.ok(short.result.stderr.includes("at least 32 characters"));
  assert.equal(short.result.stderr.includes("DO-NOT-ECHO"), false);

  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const DOLLAR = "$";
  // A GitHub environment secret, never a variable.
  assert.ok(
    workflow.includes(
      `CMS_DISTRIBUTION_SECRET: ${DOLLAR}{{ secrets.CMS_DISTRIBUTION_SECRET }}`
    )
  );
  assert.equal(workflow.includes("vars.CMS_DISTRIBUTION_SECRET"), false);
  // The API service and the CMS environment anchor (shared by cms-migrate and web-cms).
  assert.equal(
    compose
      .split("\n")
      .filter((line) =>
        line.includes(
          `CMS_DISTRIBUTION_SECRET: ${DOLLAR}{CMS_DISTRIBUTION_SECRET:-}`
        )
      ).length,
    2
  );
});

test("the CMS gets the weather site origin from BASE_DOMAIN, the same value web-cap uses", () => {
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const DOLLAR = "$";
  const line = `      GMS_SITE_URL: https://weather.${DOLLAR}{BASE_DOMAIN}`;
  // The CMS environment anchor (shared by cms-migrate and web-cms) carries the line...
  const anchorStart = compose.indexOf("  cms-migrate:");
  const anchorEnd = compose.indexOf("  web-cms:");
  assert.ok(anchorStart > 0 && anchorEnd > anchorStart);
  assert.ok(compose.slice(anchorStart, anchorEnd).includes(line));
  // ...and it is exactly the value web-cap already uses: one line in each service.
  assert.equal(compose.split("\n").filter((text) => text === line).length, 2);
  // Built from BASE_DOMAIN, so staging and production each get their own weather site.
  // It is not a new GitHub variable or secret.
  assert.equal(workflow.includes("GMS_SITE_URL"), false);
});

// Cloudflare proxy switch (docs/operations/cloudflare-proxy.md): one variable
// moves Traefik's trusted ranges, the per-client cap, the visitor hops and the
// certificate challenge together; unset is Traefik's default.
const EDGE_NAMES = [
  "CLOUDFLARE_PROXY_ENABLED",
  "VISITOR_IP_PROXY_HOPS",
  "TRAEFIK_FORWARDED_HEADERS",
  "TRAEFIK_CLIENT_IP_DEPTH",
  "TRAEFIK_ACME_CHALLENGE",
  "TRAEFIK_ORIGIN_GATE_RULE",
];
const ORIGIN_SECRET = "a1b2c3d4".repeat(8);
const PROXY_ON = {
  CLOUDFLARE_PROXY_ENABLED: "true",
  CLOUDFLARE_ORIGIN_SECRET: ORIGIN_SECRET,
};
const CIDR_LINE = /^[0-9a-f:.]+\/\d+$/u;
const SWITCH_PASS =
  /^\s+CLOUDFLARE_PROXY_ENABLED: \$\{\{ vars\.CLOUDFLARE_PROXY_ENABLED \}\}$/mu;

function edgeValues(output) {
  return Object.fromEntries(
    EDGE_NAMES.map((name) => [
      name,
      JSON.parse(GENERATED_LINE(output, name).slice(name.length + 1)),
    ])
  );
}

function vendoredRanges() {
  return readFileSync("infra/cloudflare/ip-ranges.txt", "utf8")
    .split("\n")
    .filter((line) => CIDR_LINE.test(line));
}

test("the Cloudflare switch is off by default and leaves Traefik at its defaults", () => {
  for (const value of [undefined, "", "false"]) {
    const { result, output } = renderFor("production", {
      CLOUDFLARE_PROXY_ENABLED: value,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(edgeValues(output), {
      CLOUDFLARE_PROXY_ENABLED: "false",
      VISITOR_IP_PROXY_HOPS: "1",
      TRAEFIK_FORWARDED_HEADERS: "insecure=false",
      TRAEFIK_CLIENT_IP_DEPTH: "0",
      TRAEFIK_ACME_CHALLENGE: "tlschallenge=true",
      TRAEFIK_ORIGIN_GATE_RULE: "ClientIP(`255.255.255.255/32`)",
    });
  }
});

test("staging refuses to render unless the Cloudflare origin gate is on", () => {
  for (const value of [undefined, "", "false"]) {
    const { result } = render({ CLOUDFLARE_PROXY_ENABLED: value });
    assert.notEqual(result.status, 0, String(value));
    assert.ok(
      result.stderr.includes("CLOUDFLARE_PROXY_ENABLED must be true on staging")
    );
  }
  assert.equal(render({ CLOUDFLARE_PROXY_ENABLED: "true" }).result.status, 0);
});

test("the Cloudflare switch trusts exactly the vendored ranges and moves hops, depth and challenge", () => {
  const { result, output } = render(PROXY_ON);
  assert.equal(result.status, 0, result.stderr);
  const values = edgeValues(output);
  assert.equal(values.CLOUDFLARE_PROXY_ENABLED, "true");
  assert.equal(values.VISITOR_IP_PROXY_HOPS, "2");
  assert.equal(values.TRAEFIK_CLIENT_IP_DEPTH, "1");
  assert.equal(values.TRAEFIK_ACME_CHALLENGE, "httpchallenge.entrypoint=web");
  const [key, list] = values.TRAEFIK_FORWARDED_HEADERS.split("=");
  assert.equal(key, "trustedIPs");
  const trusted = list.split(",");
  assert.deepEqual([...trusted].sort(), [...vendoredRanges()].sort());
  assert.ok(
    trusted.some((range) => range.includes(":")),
    "IPv6 ranges"
  );
  for (const everything of ["0.0.0.0/0", "::/0"])
    assert.equal(trusted.includes(everything), false);
});

test("the Cloudflare switch refuses anything but true or false", () => {
  for (const value of ["yes", "1", "TRUE", "on"]) {
    const { result } = render({ CLOUDFLARE_PROXY_ENABLED: value });
    assert.notEqual(result.status, 0, value);
    assert.ok(result.stderr.includes("CLOUDFLARE_PROXY_ENABLED"));
  }
});

test("deploy.yml passes the Sentry crons switch from the GitHub environment", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, SENTRY_CRONS_FROM_VARS);
});

test("the newsletter digest switch renders true only for true, false when unset or empty", () => {
  for (const [value, expected] of [
    [undefined, "false"],
    ["", "false"],
    ["false", "false"],
    ["true", "true"],
  ]) {
    const { result, output } = render({ NEWSLETTER_DIGEST_ENABLED: value });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "NEWSLETTER_DIGEST_ENABLED"),
      `NEWSLETTER_DIGEST_ENABLED="${expected}"`,
      String(value)
    );
  }
});

test("the newsletter digest switch refuses anything but true or false", () => {
  for (const value of ["yes", "1", "TRUE", "on", " true"]) {
    const { result } = render({ NEWSLETTER_DIGEST_ENABLED: value });
    assert.notEqual(result.status, 0, value);
    assert.ok(result.stderr.includes("NEWSLETTER_DIGEST_ENABLED"));
  }
});

test("deploy.yml passes the newsletter digest switch from the GitHub environment", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, NEWSLETTER_DIGEST_FROM_VARS);
});

test("the business self sign-up switch renders true only for true, false when unset or empty", () => {
  for (const [value, expected] of [
    [undefined, "false"],
    ["", "false"],
    ["false", "false"],
    ["true", "true"],
  ]) {
    const { result, output } = render({ BOOKINGS_SELF_SIGNUP_ENABLED: value });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "BOOKINGS_SELF_SIGNUP_ENABLED"),
      `BOOKINGS_SELF_SIGNUP_ENABLED="${expected}"`,
      String(value)
    );
  }
});

test("the business self sign-up switch refuses anything but true or false", () => {
  for (const value of ["yes", "1", "TRUE", "on", " true"]) {
    const { result } = render({ BOOKINGS_SELF_SIGNUP_ENABLED: value });
    assert.notEqual(result.status, 0, value);
    assert.ok(result.stderr.includes("BOOKINGS_SELF_SIGNUP_ENABLED"));
  }
});

test("the Events Turnstile switch renders true only for true, false when unset or empty", () => {
  for (const [value, expected] of [
    [undefined, "false"],
    ["", "false"],
    ["false", "false"],
    ["true", "true"],
  ]) {
    const { result, output } = render({ EVENTS_TURNSTILE_ENABLED: value });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "EVENTS_TURNSTILE_ENABLED"),
      `EVENTS_TURNSTILE_ENABLED="${expected}"`,
      String(value)
    );
  }
});

test("the Events Turnstile switch refuses anything but true or false", () => {
  for (const value of ["yes", "1", "TRUE", "on", " true"]) {
    const { result } = render({ EVENTS_TURNSTILE_ENABLED: value });
    assert.notEqual(result.status, 0, value);
    assert.ok(result.stderr.includes("EVENTS_TURNSTILE_ENABLED"));
  }
});

test("deploy.yml passes the Events Turnstile switch from the GitHub environment", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, EVENTS_TURNSTILE_FROM_VARS);
});

const EMERGENCY_OFF_LINE = (output) =>
  GENERATED_LINE(output, "TURNSTILE_EMERGENCY_OFF");
const BOT_CHECK_REFUSED = "production needs the bot check: ";
const EMERGENCY_WARNING = "::warning title=Bot check emergency switch on::";

test("the bot check emergency switch renders true only for true, false when unset or empty", () => {
  for (const environment of ["staging", "production"]) {
    for (const [value, expected] of [
      [undefined, "false"],
      ["", "false"],
      ["false", "false"],
      ["true", "true"],
    ]) {
      const { result, output } = renderFor(environment, {
        TURNSTILE_EMERGENCY_OFF: value,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        EMERGENCY_OFF_LINE(output),
        `TURNSTILE_EMERGENCY_OFF="${expected}"`,
        `${environment} ${String(value)}`
      );
    }
  }
});

test("the bot check emergency switch refuses anything but true or false", () => {
  for (const environment of ["staging", "production"]) {
    for (const value of [
      "False ",
      "ture",
      "0",
      "1",
      "yes",
      "on",
      "TRUE",
      "True",
      " true",
      "true ",
      "DO-NOT-ECHO",
    ]) {
      // Production here has every bot check setting missing: an odd value must
      // be refused as an odd value, never read as "the switch is on".
      const { result } = renderFor(environment, {
        TURNSTILE_ENABLED: undefined,
        TURNSTILE_SECRET_KEY: undefined,
        AUTH_TURNSTILE_SECRET_KEY: undefined,
        TURNSTILE_EMERGENCY_OFF: value,
      });
      assert.notEqual(result.status, 0, `${environment} ${value}`);
      assert.ok(
        result.stderr.includes("TURNSTILE_EMERGENCY_OFF must be true or false"),
        result.stderr
      );
      assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
    }
  }
});

test("production renders with the bot check on and both secrets, without a warning", () => {
  const { result, output } = renderFor("production");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    GENERATED_LINE(output, "TURNSTILE_ENABLED"),
    'TURNSTILE_ENABLED="true"'
  );
  assert.equal(EMERGENCY_OFF_LINE(output), 'TURNSTILE_EMERGENCY_OFF="false"');
  assert.equal(result.stderr.includes(EMERGENCY_WARNING), false);
});

test("production accepts true in any case or spacing and writes it back as true", () => {
  for (const value of ["true", "True", "TRUE", " true ", "true\t", " True"]) {
    const { result, output } = renderFor("production", {
      TURNSTILE_ENABLED: value,
    });
    assert.equal(result.status, 0, `${JSON.stringify(value)} ${result.stderr}`);
    assert.equal(
      GENERATED_LINE(output, "TURNSTILE_ENABLED"),
      'TURNSTILE_ENABLED="true"',
      JSON.stringify(value)
    );
  }
});

test("production refuses a bot check switch that is not a true or false word", () => {
  // Same rule as BILLING_STRIPE_LIVE_ENABLED: 1, yes and on are not accepted.
  for (const value of ["1", "0", "yes", "on", "ture", "t rue", "DO-NOT-ECHO"]) {
    for (const off of [undefined, "true"]) {
      const { result, output } = renderFor("production", {
        TURNSTILE_ENABLED: value,
        TURNSTILE_EMERGENCY_OFF: off,
      });
      assert.notEqual(result.status, 0, `${value} ${String(off)}`);
      assert.equal(output, "");
      assert.ok(
        result.stderr.includes("TURNSTILE_ENABLED must be true or false"),
        result.stderr
      );
      assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
    }
  }
});

test("staging normalises a true or false word and keeps any other value as given", () => {
  for (const [value, expected] of [
    ["True", "true"],
    [" false ", "false"],
    ["", ""],
    ["1", "1"],
  ]) {
    const { result, output } = renderFor("staging", {
      TURNSTILE_ENABLED: value,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "TURNSTILE_ENABLED"),
      `TURNSTILE_ENABLED="${expected}"`,
      JSON.stringify(value)
    );
  }
});

test("production refuses to render without the bot check, naming every gap and no value", () => {
  for (const [change, gaps] of [
    [{ TURNSTILE_ENABLED: undefined }, ["TURNSTILE_ENABLED must be true"]],
    [{ TURNSTILE_ENABLED: "" }, ["TURNSTILE_ENABLED must be true"]],
    [{ TURNSTILE_ENABLED: "false" }, ["TURNSTILE_ENABLED must be true"]],
    // A recognised word that is not true is still a gap, in any case or spacing.
    [{ TURNSTILE_ENABLED: "False" }, ["TURNSTILE_ENABLED must be true"]],
    [{ TURNSTILE_ENABLED: " false " }, ["TURNSTILE_ENABLED must be true"]],
    [{ TURNSTILE_ENABLED: "   " }, ["TURNSTILE_ENABLED must be true"]],
    [{ TURNSTILE_SECRET_KEY: undefined }, ["TURNSTILE_SECRET_KEY is required"]],
    [{ TURNSTILE_SECRET_KEY: "   " }, ["TURNSTILE_SECRET_KEY is required"]],
    [
      { AUTH_TURNSTILE_SECRET_KEY: "" },
      ["AUTH_TURNSTILE_SECRET_KEY is required"],
    ],
    [
      { AUTH_TURNSTILE_SECRET_KEY: " \t" },
      ["AUTH_TURNSTILE_SECRET_KEY is required"],
    ],
    // Two gaps at once: both are named.
    [
      { TURNSTILE_ENABLED: "false", AUTH_TURNSTILE_SECRET_KEY: undefined },
      [
        "TURNSTILE_ENABLED must be true",
        "AUTH_TURNSTILE_SECRET_KEY is required",
      ],
    ],
    // Nothing set.
    [
      {
        TURNSTILE_ENABLED: undefined,
        TURNSTILE_SECRET_KEY: undefined,
        AUTH_TURNSTILE_SECRET_KEY: undefined,
      },
      [
        "TURNSTILE_ENABLED must be true",
        "TURNSTILE_SECRET_KEY is required",
        "AUTH_TURNSTILE_SECRET_KEY is required",
      ],
    ],
  ]) {
    for (const off of [undefined, "", "false"]) {
      const { result, output } = renderFor("production", {
        TURNSTILE_SECRET_KEY: "turnstile-secret-DO-NOT-ECHO",
        AUTH_TURNSTILE_SECRET_KEY: "auth-secret-DO-NOT-ECHO",
        ...change,
        TURNSTILE_EMERGENCY_OFF: off,
      });
      const label = `${JSON.stringify(change)} ${String(off)}`;
      assert.notEqual(result.status, 0, label);
      // Nothing is written, so core.sh stops before any container is replaced.
      assert.equal(output, "", label);
      assert.ok(
        result.stderr.includes(
          `${BOT_CHECK_REFUSED}${gaps.join("; ")} (emergency only: TURNSTILE_EMERGENCY_OFF=true)`
        ),
        result.stderr
      );
      assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
    }
  }
});

test("the emergency switch lets production render without the bot check, and warns", () => {
  for (const change of [
    { TURNSTILE_ENABLED: "false" },
    { TURNSTILE_SECRET_KEY: undefined },
    { AUTH_TURNSTILE_SECRET_KEY: undefined },
    {
      TURNSTILE_ENABLED: undefined,
      TURNSTILE_SECRET_KEY: undefined,
      AUTH_TURNSTILE_SECRET_KEY: undefined,
    },
    // On with nothing missing still warns: the switch must not be left behind.
    {},
  ]) {
    const { result, output } = renderFor("production", {
      TURNSTILE_SECRET_KEY: "turnstile-secret-DO-NOT-ECHO",
      AUTH_TURNSTILE_SECRET_KEY: "auth-secret-DO-NOT-ECHO",
      ...change,
      TURNSTILE_EMERGENCY_OFF: "true",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(EMERGENCY_OFF_LINE(output), 'TURNSTILE_EMERGENCY_OFF="true"');
    assert.ok(result.stderr.includes(EMERGENCY_WARNING), result.stderr);
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
  }
});

test("staging renders without the bot check and never warns about the switch", () => {
  for (const off of [undefined, "false", "true"]) {
    const { result, output } = renderFor("staging", {
      TURNSTILE_ENABLED: undefined,
      TURNSTILE_SECRET_KEY: undefined,
      AUTH_TURNSTILE_SECRET_KEY: undefined,
      TURNSTILE_EMERGENCY_OFF: off,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "TURNSTILE_ENABLED"),
      'TURNSTILE_ENABLED=""'
    );
    assert.equal(result.stderr.includes(EMERGENCY_WARNING), false);
    assert.equal(result.stderr.includes(BOT_CHECK_REFUSED), false);
  }
});

test("deploy.yml and compose pass the emergency switch to the API only, off by default", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, EMERGENCY_OFF_FROM_VARS);
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const passes = compose.match(/^\s+TURNSTILE_EMERGENCY_OFF: .*$/gmu) ?? [];
  assert.equal(passes.length, 1, passes.join("\n"));
  assert.match(passes[0].trim(), EMERGENCY_OFF_IN_COMPOSE);
  const api = compose.split(SERVICE_START).find((s) => s.startsWith("  api:"));
  assert.ok(api?.includes("TURNSTILE_EMERGENCY_OFF:"), "api service");
});

test("the Events Turnstile hostnames are optional and kept as clean hostnames", () => {
  for (const [value, expected] of [
    [undefined, ""],
    ["", ""],
    ["events.barrels.gd", "events.barrels.gd"],
    [
      "events.barrels.gd, events.staging.barrels.gd",
      "events.barrels.gd,events.staging.barrels.gd",
    ],
  ]) {
    const { result, output } = render({ EVENTS_TURNSTILE_HOSTNAMES: value });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "EVENTS_TURNSTILE_HOSTNAMES"),
      `EVENTS_TURNSTILE_HOSTNAMES="${expected}"`,
      String(value)
    );
  }
});

test("the Events Turnstile hostnames refuse anything but hostnames", () => {
  for (const value of [
    "https://events.barrels.gd",
    "events.barrels.gd/x",
    "Events.Barrels.gd",
    "events",
    "events.barrels.gd,,x.gd",
    "*.barrels.gd",
  ]) {
    const { result } = render({ EVENTS_TURNSTILE_HOSTNAMES: value });
    assert.notEqual(result.status, 0, value);
    assert.ok(result.stderr.includes("EVENTS_TURNSTILE_HOSTNAMES"));
  }
});

test("deploy.yml passes the business self sign-up switch from the GitHub environment", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, SELF_SIGNUP_FROM_VARS);
});

test("deploy.yml passes the Cloudflare switch from the GitHub environment", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, SWITCH_PASS);
});

test("the origin gate refuses Cloudflare addresses without the secret, and accepts a previous one", () => {
  const { result, output } = render({
    ...PROXY_ON,
    CLOUDFLARE_ORIGIN_SECRET_PREVIOUS: "f0e1d2c3".repeat(8),
  });
  assert.equal(result.status, 0, result.stderr);
  const rule = edgeValues(output).TRAEFIK_ORIGIN_GATE_RULE;
  const sources = vendoredRanges().map((range) => `ClientIP(\`${range}\`)`);
  assert.equal(
    rule,
    `(${sources.join(" || ")}) && !Header(\`X-Barrels-Origin\`, \`${ORIGIN_SECRET}\`) && !Header(\`X-Barrels-Origin\`, \`${"f0e1d2c3".repeat(8)}\`)`
  );
  // The secret appears only inside the gate rule, never as its own variable.
  assert.equal(
    output.split("\n").filter((line) => line.includes(ORIGIN_SECRET)).length,
    1
  );
});

test("the origin secret is required when the switch is on, well formed and unique, never echoed", () => {
  const shared =
    "test-only-configuration-value-32-characters-TRUSTED_WEB_SECRET";
  for (const [change, reason] of [
    [{ CLOUDFLARE_ORIGIN_SECRET: "" }, "is required"],
    [{ CLOUDFLARE_ORIGIN_SECRET: "short-DO-NOT-ECHO" }, "32 to 128"],
    [
      { CLOUDFLARE_ORIGIN_SECRET: `${"x".repeat(40)}\`DO-NOT-ECHO` },
      "32 to 128",
    ],
    [
      { CLOUDFLARE_ORIGIN_SECRET_PREVIOUS: "bad value DO-NOT-ECHO" },
      "PREVIOUS",
    ],
    [{ CLOUDFLARE_ORIGIN_SECRET: shared }, "differ"],
  ]) {
    const { result } = render({ ...PROXY_ON, ...change });
    assert.notEqual(result.status, 0, JSON.stringify(change));
    assert.ok(result.stderr.includes(reason), `${reason}: ${result.stderr}`);
    for (const secret of ["DO-NOT-ECHO", ORIGIN_SECRET, shared])
      assert.equal(result.stderr.includes(secret), false);
  }
  // Off, the secret is not needed and not used.
  const off = renderFor("production", {
    CLOUDFLARE_PROXY_ENABLED: "false",
    CLOUDFLARE_ORIGIN_SECRET: "",
  });
  assert.equal(off.result.status, 0, off.result.stderr);
});

test("deploy.yml passes the origin secrets from the GitHub environment", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  for (const name of [
    "CLOUDFLARE_ORIGIN_SECRET",
    "CLOUDFLARE_ORIGIN_SECRET_PREVIOUS",
  ])
    assert.ok(
      workflow.includes(`          ${name}: \${{ secrets.${name} }}`),
      `${name} is not passed`
    );
});

test("PAYSLIP_HMAC_KEYS renders empty by default, validates keyid:secret pairs without echoing them, and reaches only the API", () => {
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "PAYSLIP_HMAC_KEYS"),
    'PAYSLIP_HMAC_KEYS=""'
  );

  const current = `k2:${"a".repeat(40)}`;
  const retained = `k1:${"b".repeat(32)}`;
  const set = render({ PAYSLIP_HMAC_KEYS: `${current}, ${retained}` });
  assert.equal(set.result.status, 0, set.result.stderr);
  assert.equal(
    GENERATED_LINE(set.output, "PAYSLIP_HMAC_KEYS"),
    `PAYSLIP_HMAC_KEYS="${current},${retained}"`
  );

  for (const bad of [
    "no-separator",
    `bad id:${"c".repeat(40)}`,
    "k1:short-DO-NOT-ECHO",
    `k1:${"d".repeat(31)}`,
    `k1:${"e".repeat(40)},k1:${"f".repeat(40)}`,
    `k1:${"g".repeat(20)}$${"g".repeat(20)}`,
  ]) {
    const { result } = render({ PAYSLIP_HMAC_KEYS: bad });
    assert.notEqual(result.status, 0, bad);
    assert.ok(result.stderr.includes("PAYSLIP_HMAC_KEYS"));
    assert.equal(result.stderr.includes("DO-NOT-ECHO"), false);
    assert.equal(result.stderr.includes("g".repeat(20)), false);
    assert.equal(result.stderr.includes("e".repeat(40)), false);
  }

  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const DOLLAR = "$";
  assert.ok(
    workflow.includes(
      `PAYSLIP_HMAC_KEYS: ${DOLLAR}{{ secrets.PAYSLIP_HMAC_KEYS }}`
    )
  );
  assert.equal(workflow.includes("vars.PAYSLIP_HMAC_KEYS"), false);
  const line = `PAYSLIP_HMAC_KEYS: ${DOLLAR}{PAYSLIP_HMAC_KEYS:-}`;
  const lines = compose.split("\n").filter((entry) => entry.includes(line));
  assert.equal(lines.length, 1);
  // Inside the api service only: after "  api:" and before "  redis:".
  const api = compose.slice(
    compose.indexOf("\n  api:\n"),
    compose.indexOf("\n  redis:\n")
  );
  assert.ok(api.includes(line));
});

test("EVENTS_SCAN_SIGNING_KEY renders empty by default, needs 32 characters without echoing, comes from a secret and reaches only the API", () => {
  const unset = render();
  assert.equal(unset.result.status, 0, unset.result.stderr);
  assert.equal(
    GENERATED_LINE(unset.output, "EVENTS_SCAN_SIGNING_KEY"),
    'EVENTS_SCAN_SIGNING_KEY=""'
  );

  const value = `scan-fixture-${"x".repeat(32)}`;
  const set = render({ EVENTS_SCAN_SIGNING_KEY: value });
  assert.equal(set.result.status, 0, set.result.stderr);
  assert.equal(
    GENERATED_LINE(set.output, "EVENTS_SCAN_SIGNING_KEY"),
    `EVENTS_SCAN_SIGNING_KEY="${value}"`
  );

  const short = render({ EVENTS_SCAN_SIGNING_KEY: "short-DO-NOT-ECHO" });
  assert.notEqual(short.result.status, 0);
  assert.ok(short.result.stderr.includes("EVENTS_SCAN_SIGNING_KEY"));
  assert.ok(short.result.stderr.includes("at least 32 characters"));
  assert.equal(short.result.stderr.includes("DO-NOT-ECHO"), false);

  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const DOLLAR = "$";
  assert.ok(
    workflow.includes(
      `EVENTS_SCAN_SIGNING_KEY: ${DOLLAR}{{ secrets.EVENTS_SCAN_SIGNING_KEY }}`
    )
  );
  assert.equal(workflow.includes("vars.EVENTS_SCAN_SIGNING_KEY"), false);
  const line = `EVENTS_SCAN_SIGNING_KEY: ${DOLLAR}{EVENTS_SCAN_SIGNING_KEY:-}`;
  const lines = compose.split("\n").filter((entry) => entry.includes(line));
  assert.equal(lines.length, 1);
  const api = compose.slice(
    compose.indexOf("\n  api:\n"),
    compose.indexOf("\n  redis:\n")
  );
  assert.ok(api.includes(line));
});

test("PUBLIC_CLIENT_EMAIL_CODE_ENABLED renders true unless false, refuses other values, comes from a variable and reaches only the API", () => {
  for (const [value, expected] of [
    [undefined, "true"],
    ["", "true"],
    ["true", "true"],
    ["false", "false"],
  ]) {
    const { result, output } = render({
      PUBLIC_CLIENT_EMAIL_CODE_ENABLED: value,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "PUBLIC_CLIENT_EMAIL_CODE_ENABLED"),
      `PUBLIC_CLIENT_EMAIL_CODE_ENABLED="${expected}"`,
      String(value)
    );
  }
  for (const value of ["yes", "1", "TRUE", "off", " false"]) {
    const { result } = render({ PUBLIC_CLIENT_EMAIL_CODE_ENABLED: value });
    assert.notEqual(result.status, 0, value);
    assert.ok(result.stderr.includes("PUBLIC_CLIENT_EMAIL_CODE_ENABLED"));
  }

  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  const DOLLAR = "$";
  assert.ok(
    workflow.includes(
      `PUBLIC_CLIENT_EMAIL_CODE_ENABLED: ${DOLLAR}{{ vars.PUBLIC_CLIENT_EMAIL_CODE_ENABLED }}`
    )
  );
  assert.equal(
    workflow.includes("secrets.PUBLIC_CLIENT_EMAIL_CODE_ENABLED"),
    false
  );
  const line = `PUBLIC_CLIENT_EMAIL_CODE_ENABLED: ${DOLLAR}{PUBLIC_CLIENT_EMAIL_CODE_ENABLED:-true}`;
  const lines = compose.split("\n").filter((entry) => entry.includes(line));
  assert.equal(lines.length, 1);
  const api = compose.slice(
    compose.indexOf("\n  api:\n"),
    compose.indexOf("\n  redis:\n")
  );
  assert.ok(api.includes(line));
});

const POSTGRES_18 = `postgres:18@sha256:${"f".repeat(64)}`;
const POSTGRES_17 = `postgres:17@sha256:${"a".repeat(64)}`;
const VOLUME_SWITCH_PASS =
  /^\s+CORE_PGDATA_VOLUME: \$\{\{ vars\.CORE_PGDATA_VOLUME \}\}$/mu;
const SHELL_PGDATA_VOLUME = /^\s+PGDATA_VOLUME:/mu;

test("the core database image, data mount and volume render as one PostgreSQL major", () => {
  const legacy = render();
  assert.equal(legacy.result.status, 0, legacy.result.stderr);
  assert.equal(
    GENERATED_LINE(legacy.output, "CORE_POSTGRES_IMAGE"),
    `CORE_POSTGRES_IMAGE="${POSTGRES_17}"`
  );
  assert.equal(
    GENERATED_LINE(legacy.output, "CORE_POSTGRES_DATA_MOUNT"),
    'CORE_POSTGRES_DATA_MOUNT="/var/lib/postgresql/data"'
  );
  // Unset CORE_PGDATA_VOLUME keeps the committed volume of the environment file.
  assert.equal(
    GENERATED_LINE(legacy.output, "PGDATA_VOLUME"),
    'PGDATA_VOLUME="grenmet-staging_pgdata-staging"'
  );

  const upgraded = render({
    CORE_POSTGRES_IMAGE: POSTGRES_18,
    CORE_PGDATA_VOLUME: "grenmet-staging_pgdata18",
  });
  assert.equal(upgraded.result.status, 0, upgraded.result.stderr);
  assert.equal(
    GENERATED_LINE(upgraded.output, "CORE_POSTGRES_DATA_MOUNT"),
    'CORE_POSTGRES_DATA_MOUNT="/var/lib/postgresql"'
  );
  assert.equal(
    GENERATED_LINE(upgraded.output, "PGDATA_VOLUME"),
    'PGDATA_VOLUME="grenmet-staging_pgdata18"'
  );
});

test("an image and a volume of different PostgreSQL majors are refused before any change", () => {
  for (const change of [
    // 18 on the old 17 volume: 18 would refuse to start and the database would be down.
    { CORE_POSTGRES_IMAGE: POSTGRES_18 },
    { CORE_POSTGRES_IMAGE: POSTGRES_18, CORE_PGDATA_VOLUME: "grenmet_pgdata" },
    // 17 on the new volume, for example a rollback of only one of the two variables.
    { CORE_PGDATA_VOLUME: "grenmet_pgdata18" },
  ]) {
    const { result } = render(change);
    assert.notEqual(result.status, 0, JSON.stringify(change));
    assert.ok(
      result.stderr.includes(
        "change CORE_POSTGRES_IMAGE and CORE_PGDATA_VOLUME together"
      ),
      result.stderr
    );
  }
});

test("only approved, digest-pinned PostgreSQL images and plain volume names are accepted", () => {
  for (const image of [
    "postgres:18",
    `postgres:16@sha256:${"a".repeat(64)}`,
    `postgres:19@sha256:${"a".repeat(64)}`,
    `postgres:latest@sha256:${"a".repeat(64)}`,
    `postgis/postgis:18-3.6@sha256:${"a".repeat(64)}`,
  ]) {
    const { result } = render({ CORE_POSTGRES_IMAGE: image });
    assert.notEqual(result.status, 0, image);
    assert.ok(result.stderr.includes("CORE_POSTGRES_IMAGE"), image);
  }
  for (const volume of [
    "../grenmet_pgdata18",
    "grenmet pgdata18",
    "-pgdata18",
  ]) {
    const { result } = render({
      CORE_POSTGRES_IMAGE: POSTGRES_18,
      CORE_PGDATA_VOLUME: volume,
    });
    assert.notEqual(result.status, 0, volume);
    assert.ok(result.stderr.includes("CORE_PGDATA_VOLUME"), volume);
  }
  // PostGIS stays behind the operator-recorded restore verification on both majors.
  const postgis = `postgis/postgis:18-3.7@sha256:${"c".repeat(64)}`;
  const unverified = render({
    CORE_POSTGRES_IMAGE: postgis,
    CORE_PGDATA_VOLUME: "grenmet_pgdata18",
  });
  assert.notEqual(unverified.result.status, 0);
  const verified = render({
    CORE_POSTGRES_IMAGE: postgis,
    CORE_PGDATA_VOLUME: "grenmet_pgdata18",
    POSTGIS_RESTORE_VERIFIED: "true",
  });
  assert.equal(verified.result.status, 0, verified.result.stderr);
});

test("deploy.yml passes the volume switch under a name Compose never reads from the shell", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, VOLUME_SWITCH_PASS);
  // An exported PGDATA_VOLUME, even empty, would override both env files in Compose.
  assert.doesNotMatch(workflow, SHELL_PGDATA_VOLUME);
  const compose = readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  );
  assert.ok(compose.includes("- pgdata:${CORE_POSTGRES_DATA_MOUNT:?"));
});

// Application storage reads STORAGE_* everywhere (issue #1146); staging may fall
// back to its old DO_SPACES_* names, passed by deploy.yml as LEGACY_DO_SPACES_*.
const STORAGE = {
  STORAGE_ENDPOINT_URL: "https://new.example.test",
  STORAGE_REGION: "new-region",
  STORAGE_BUCKET: "new-bucket",
  STORAGE_ACCESS_KEY_ID: "new-key-id",
  STORAGE_SECRET_ACCESS_KEY: "new-secret-DO-NOT-ECHO",
};
const LEGACY_STORAGE = {
  LEGACY_DO_SPACES_ENDPOINT: "https://old.example.test",
  LEGACY_DO_SPACES_REGION: "old-region",
  LEGACY_DO_SPACES_BUCKET: "old-bucket",
  LEGACY_DO_SPACES_ACCESS_KEY_ID: "old-key-id",
  LEGACY_DO_SPACES_SECRET_ACCESS_KEY: "old-secret-DO-NOT-ECHO",
};
const STORAGE_NOTICE = /^::warning title=Deprecated deploy setting::/mu;
const UNSET_STORAGE = Object.fromEntries(
  [...Object.keys(STORAGE), ...Object.keys(LEGACY_STORAGE)].map((key) => [
    key,
    undefined,
  ])
);

function renderStorage(environment, change) {
  const directory = mkdtempSync(join(tmpdir(), "delivery-storage-"));
  const summary = join(directory, "summary.md");
  writeFileSync(summary, "");
  try {
    const { result, output } = renderFor(environment, {
      ...UNSET_STORAGE,
      GITHUB_STEP_SUMMARY: summary,
      // Set, so that the summary has nothing else to say.
      NON_PRODUCTION_RECIPIENTS: "tester@example.test",
      ...change,
    });
    const storage = Object.fromEntries(
      Object.keys(STORAGE).map((key) => [
        key,
        JSON.parse(
          GENERATED_LINE(output, key)?.split("=").slice(1).join("=") ?? '""'
        ),
      ])
    );
    return { result, storage, summary: readFileSync(summary, "utf8") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("application storage uses STORAGE_* when set, without a notice", () => {
  for (const environment of ["staging", "production"]) {
    const { result, storage, summary } = renderStorage(environment, {
      ...STORAGE,
      ...LEGACY_STORAGE,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(storage, STORAGE, environment);
    assert.equal(summary, "");
    assert.equal(result.stdout.includes("Deprecated"), false);
  }
});

test("staging falls back to DO_SPACES_* and says so by name only", () => {
  const { result, storage, summary } = renderStorage("staging", LEGACY_STORAGE);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(storage, {
    STORAGE_ENDPOINT_URL: "https://old.example.test",
    STORAGE_REGION: "old-region",
    STORAGE_BUCKET: "old-bucket",
    STORAGE_ACCESS_KEY_ID: "old-key-id",
    STORAGE_SECRET_ACCESS_KEY: "old-secret-DO-NOT-ECHO",
  });
  assert.match(result.stdout, STORAGE_NOTICE);
  assert.ok(summary.includes("DO_SPACES_BUCKET"), summary);
  assert.ok(summary.includes("STORAGE_SECRET_ACCESS_KEY"), summary);
  for (const text of [result.stdout, result.stderr, summary])
    assert.equal(text.includes("DO-NOT-ECHO") || text.includes("old-"), false);
});

test("production never reads DO_SPACES_* as application storage", () => {
  const { result, storage, summary } = renderStorage(
    "production",
    LEGACY_STORAGE
  );
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Object.values(storage).every((value) => value === ""));
  assert.equal(summary, "");
});

test("with neither STORAGE_* nor DO_SPACES_* set, storage stays off without a notice", () => {
  for (const environment of ["staging", "production"]) {
    const { result, storage, summary } = renderStorage(environment, {});
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Object.values(storage).every((value) => value === ""));
    assert.equal(summary, "");
    assert.equal(result.stdout.includes("Deprecated"), false);
  }
});

test("deploy.yml passes STORAGE_* as is and the old names on staging only; core.sh lets the rendered file decide", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  for (const [key, old] of [
    ["STORAGE_ENDPOINT_URL", "DO_SPACES_ENDPOINT"],
    ["STORAGE_REGION", "DO_SPACES_REGION"],
    ["STORAGE_BUCKET", "DO_SPACES_BUCKET"],
    ["STORAGE_ACCESS_KEY_ID", "DO_SPACES_ACCESS_KEY_ID"],
    ["STORAGE_SECRET_ACCESS_KEY", "DO_SPACES_SECRET_ACCESS_KEY"],
  ]) {
    assert.ok(
      workflow.includes(`          ${key}: \${{ secrets.${key} }}\n`),
      `${key} in deploy.yml`
    );
    assert.ok(
      workflow.includes(
        `          LEGACY_${old}: \${{ inputs.environment == 'staging' && secrets.${old} || '' }}\n`
      ),
      `LEGACY_${old} in deploy.yml`
    );
  }
  const core = readFileSync("scripts/production/core.sh", "utf8");
  const render = core.indexOf("render-env.py");
  const unset = core.indexOf(
    "unset STORAGE_ENDPOINT_URL STORAGE_REGION STORAGE_BUCKET STORAGE_ACCESS_KEY_ID STORAGE_SECRET_ACCESS_KEY"
  );
  assert.ok(render > 0 && unset > render, "unset follows render-env.py");
  assert.ok(unset < core.indexOf("--env-file runtime/.env.local"));
});

// WiPay (#1671 item 7): plain settings from GitHub variables, each with the app's default.
const WIPAY_VARIABLES = {
  PAYMENTS_WIPAY_FEE_STRUCTURE: "customer_pay",
  PAYMENTS_WIPAY_METHOD: "3co_simple",
  PAYMENTS_WIPAY_COUNTRY_CODE: "JM",
  PAYMENTS_WIPAY_ORIGIN: "Barrels-Shop_1",
};

test("WiPay settings render the app defaults when unset or blank, in both environments", () => {
  for (const environment of ["staging", "production"]) {
    const { result, output } = renderFor(environment, {
      PAYMENTS_WIPAY_FEE_STRUCTURE: "",
      PAYMENTS_WIPAY_METHOD: undefined,
      PAYMENTS_WIPAY_COUNTRY_CODE: "",
      PAYMENTS_WIPAY_ORIGIN: undefined,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      GENERATED_LINE(output, "PAYMENTS_WIPAY_FEE_STRUCTURE"),
      'PAYMENTS_WIPAY_FEE_STRUCTURE="merchant_absorb"',
      environment
    );
    assert.equal(
      GENERATED_LINE(output, "PAYMENTS_WIPAY_METHOD"),
      'PAYMENTS_WIPAY_METHOD="credit_card_co"',
      environment
    );
    assert.equal(
      GENERATED_LINE(output, "PAYMENTS_WIPAY_COUNTRY_CODE"),
      'PAYMENTS_WIPAY_COUNTRY_CODE="GD"',
      environment
    );
    assert.equal(
      GENERATED_LINE(output, "PAYMENTS_WIPAY_ORIGIN"),
      'PAYMENTS_WIPAY_ORIGIN="BarrelsBookings"',
      environment
    );
  }
});

test("WiPay settings render the values they are given", () => {
  const { result, output } = renderFor("staging", WIPAY_VARIABLES);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    GENERATED_LINE(output, "PAYMENTS_WIPAY_FEE_STRUCTURE"),
    'PAYMENTS_WIPAY_FEE_STRUCTURE="customer_pay"'
  );
  assert.equal(
    GENERATED_LINE(output, "PAYMENTS_WIPAY_METHOD"),
    'PAYMENTS_WIPAY_METHOD="3co_simple"'
  );
  assert.equal(
    GENERATED_LINE(output, "PAYMENTS_WIPAY_COUNTRY_CODE"),
    'PAYMENTS_WIPAY_COUNTRY_CODE="JM"'
  );
  assert.equal(
    GENERATED_LINE(output, "PAYMENTS_WIPAY_ORIGIN"),
    'PAYMENTS_WIPAY_ORIGIN="Barrels-Shop_1"'
  );
});

test("a WiPay setting the app would refuse stops the render and never echoes the value", () => {
  for (const [name, value] of [
    ["PAYMENTS_WIPAY_FEE_STRUCTURE", "free-DO-NOT-ECHO"],
    ["PAYMENTS_WIPAY_METHOD", "card-DO-NOT-ECHO"],
    ["PAYMENTS_WIPAY_COUNTRY_CODE", "gd"],
    ["PAYMENTS_WIPAY_COUNTRY_CODE", "USA-DO-NOT-ECHO"],
    ["PAYMENTS_WIPAY_ORIGIN", "bad origin DO-NOT-ECHO"],
    ["PAYMENTS_WIPAY_ORIGIN", "x".repeat(65)],
  ]) {
    const { result } = renderFor("staging", { [name]: value });
    assert.notEqual(result.status, 0, name);
    assert.ok(result.stderr.includes(name), result.stderr);
    assert.ok(!result.stderr.includes("DO-NOT-ECHO"), result.stderr);
  }
});

test("deploy.yml passes the WiPay settings from GitHub variables, never from secrets", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  for (const name of Object.keys(WIPAY_VARIABLES)) {
    assert.ok(
      workflow.includes(`          ${name}: \${{ vars.${name} }}`),
      `${name} is not passed from vars`
    );
  }
  assert.doesNotMatch(workflow, WIPAY_FROM_SECRETS);
});

const TURNSTILE_TEST_KEYS = {
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  AUTH_TURNSTILE_SECRET_KEY: "2x0000000000000000000000000000000AA",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000BB",
  NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY: "3x00000000000000000000FF",
};

test("Cloudflare Turnstile test keys are refused in production, each of the four, with or without padding", () => {
  for (const [key, value] of Object.entries(TURNSTILE_TEST_KEYS)) {
    // Padding is stripped before the comparison, so a padded test key is refused too.
    for (const given of [value, `  ${value} `]) {
      const { result, output } = renderFor("production", { [key]: given });
      assert.notEqual(result.status, 0, `${key} ${JSON.stringify(given)}`);
      assert.equal(output, "");
      assert.ok(
        result.stderr.includes(
          `${key} is a Cloudflare Turnstile test key; production needs the real key`
        ),
        result.stderr
      );
      assert.equal(result.stderr.includes(value), false);
    }
  }
});

test("the emergency switch never lets a Turnstile test key into production", () => {
  for (const [key, value] of Object.entries(TURNSTILE_TEST_KEYS)) {
    const { result, output } = renderFor("production", {
      [key]: value,
      TURNSTILE_EMERGENCY_OFF: "true",
    });
    assert.notEqual(result.status, 0, key);
    assert.equal(output, "");
    assert.ok(
      result.stderr.includes(`${key} is a Cloudflare Turnstile test key`),
      result.stderr
    );
    assert.equal(result.stderr.includes(value), false);
  }
});

test("production accepts keys that are not Cloudflare test keys", () => {
  for (const value of [
    // The shape of a real Cloudflare key.
    "0x4AAAAAAAturnstile-fixture-01",
    // The test keys are published in this exact case; a lower-case form is not
    // one of them, so it is treated as any other value.
    "1x0000000000000000000000000000000aa",
    // Not a test key prefix.
    "4x00000000000000000000AA",
  ]) {
    for (const key of Object.keys(TURNSTILE_TEST_KEYS)) {
      const { result, output } = renderFor("production", { [key]: value });
      assert.equal(result.status, 0, `${key} ${value} ${result.stderr}`);
      assert.equal(GENERATED_LINE(output, key), `${key}="${value}"`);
    }
  }
});

test("staging renders with all four Cloudflare Turnstile test keys", () => {
  const { result, output } = renderFor("staging", TURNSTILE_TEST_KEYS);
  assert.equal(result.status, 0, result.stderr);
  for (const [key, value] of Object.entries(TURNSTILE_TEST_KEYS))
    assert.equal(GENERATED_LINE(output, key), `${key}="${value}"`);
});

// #2637: a Barrels site's consent prompt starts PostHog with the key its own
// server hands over in /runtime-env.js. Of the apps that mount the prompt for
// a site (`<PostHogProvider app="...">`), events and signal need both names on
// their service. Weather (gms) and MBIA are GAA's and GMS's sites: they get no
// key until the owner decides on a separate project and key per client
// (ADR-0033, #2672). Static exports have no server at run time.
const POSTHOG_PROMPT_APPS = ["events", "signal"];
const CLIENT_SITES_WITHOUT_POSTHOG = ["gms", "mbia"];
const POSTHOG_NAME = /NEXT_PUBLIC_POSTHOG_/u;
const PROVIDER_MOUNT = /<PostHogProvider\s+app="([a-z-]+)"/u;
const STATIC_EXPORT = /output:\s*"export"/u;
const POSTHOG_KEY_IN_SERVICE =
  /^ {6}NEXT_PUBLIC_POSTHOG_KEY: \$\{NEXT_PUBLIC_POSTHOG_KEY:-\}$/mu;
const POSTHOG_HOST_IN_SERVICE =
  /^ {6}NEXT_PUBLIC_POSTHOG_HOST: \$\{NEXT_PUBLIC_POSTHOG_HOST:-\}$/mu;
const COMPOSE_SERVICE_START = /^ {2}([a-z][a-z0-9-]*):$/u;

function composeServiceBlocks() {
  const blocks = new Map();
  let current = null;
  for (const line of readFileSync(
    "infra/docker/docker-compose.deploy.yml",
    "utf8"
  ).split("\n")) {
    const start = COMPOSE_SERVICE_START.exec(line);
    if (start) {
      current = start[1];
      blocks.set(current, "");
    } else if (current) {
      blocks.set(current, `${blocks.get(current)}${line}\n`);
    }
  }
  return blocks;
}

function providerMounts() {
  const mounted = new Set();
  for (const app of readdirSync("apps/web")) {
    const source = join("apps/web", app, "src");
    if (!existsSync(source)) {
      continue;
    }
    for (const entry of readdirSync(source, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (
        entry.isFile() &&
        entry.name.endsWith(".tsx") &&
        !entry.name.includes(".test.") &&
        PROVIDER_MOUNT.test(
          readFileSync(join(entry.parentPath, entry.name), "utf8")
        )
      ) {
        mounted.add(app);
      }
    }
  }
  return [...mounted].sort();
}

test("Barrels sites that mount the consent prompt get the PostHog key and host; client sites do not", () => {
  const blocks = composeServiceBlocks();
  const served = [];
  const staticExports = [];
  for (const app of providerMounts()) {
    if (
      STATIC_EXPORT.test(readFileSync(`apps/web/${app}/next.config.ts`, "utf8"))
    ) {
      staticExports.push(app);
      continue;
    }
    served.push(app);
    const block = blocks.get(`web-${app}`);
    assert.ok(block, `web-${app} is a deploy service`);
    if (CLIENT_SITES_WITHOUT_POSTHOG.includes(app)) {
      assert.doesNotMatch(block, POSTHOG_NAME, `web-${app} gets no PostHog`);
      continue;
    }
    assert.ok(POSTHOG_PROMPT_APPS.includes(app), `${app} is not reviewed`);
    assert.match(block, POSTHOG_KEY_IN_SERVICE, `web-${app} key`);
    assert.match(block, POSTHOG_HOST_IN_SERVICE, `web-${app} host`);
    assert.ok(
      existsSync(`apps/web/${app}/src/app/runtime-env.js/route.ts`),
      `${app} serves /runtime-env.js`
    );
  }
  // Written out so a new mount, or a site moving to a static export, is reviewed here.
  assert.deepEqual(served, ["events", "gms"]);
  assert.deepEqual(staticExports, ["docs", "elections", "mbia", "signal"]);
});

test("an unset PostHog host renders empty, so the apps fall back to the default host", () => {
  const directory = mkdtempSync(join(tmpdir(), "posthog-host-"));
  try {
    const { env, config, destination } = fixture(directory);
    execFileSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      {
        env: {
          ...env,
          NEXT_PUBLIC_POSTHOG_KEY: "phc_test_project_key_01",
          NEXT_PUBLIC_POSTHOG_HOST: "",
        },
      }
    );
    const rendered = readFileSync(destination, "utf8");
    assert.ok(
      rendered.includes('NEXT_PUBLIC_POSTHOG_KEY="phc_test_project_key_01"')
    );
    assert.ok(rendered.includes('NEXT_PUBLIC_POSTHOG_HOST=""'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the API reaches the weather database as the runtime login, prestart as its owner (#3420)", () => {
  const directory = mkdtempSync(join(tmpdir(), "delivery-env-wx-"));
  try {
    const { env, config, destination } = fixture(directory);
    execFileSync(
      "python3",
      ["scripts/production/render-env.py", config, destination],
      { env }
    );
    const rendered = readFileSync(destination, "utf8");
    const runtime = JSON.parse(
      GENERATED_LINE(rendered, "WXPRODUCTS_RUNTIME_DB_URL")
        .split("=")
        .slice(1)
        .join("=")
    ).replaceAll("$$", "$");
    assert.equal(new URL(runtime).username, "app_runtime");
    assert.equal(new URL(runtime).pathname, "/wxproducts");
    assert.equal(
      decodeURIComponent(new URL(runtime).password),
      env.FASTAPI_DB_PASSWORD
    );
    assert.ok(GENERATED_LINE(rendered, "WXPRODUCTS_DB_URL"));

    const compose = readFileSync(
      "infra/docker/docker-compose.deploy.yml",
      "utf8"
    );
    const service = (name) =>
      compose
        .split(WX_SERVICE_SPLIT)
        .find((block) => block.startsWith(`${name}:`));
    assert.match(service("prestart"), WX_OWNER_URL);
    assert.match(service("api"), WX_RUNTIME_URL);
    assert.match(service("worker"), WX_RUNTIME_URL);
    assert.match(compose, WX_GRANT_MOUNT);
    assert.match(
      readFileSync("scripts/production/core.sh", "utf8"),
      WX_GRANT_CALL
    );

    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        "WXPRODUCTS_DB_USER=wxproducts",
        "WXPRODUCTS_DB_USER=app_runtime"
      )
    );
    assert.notEqual(
      spawnSync(
        "python3",
        ["scripts/production/render-env.py", config, destination],
        { env }
      ).status,
      0,
      "the runtime login must not be the weather owner"
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Point-in-time recovery (#2195, docs/operations/pitr.md). Test values only.
const PITR_SETTINGS = recoverySettings("staging");
const APPROVED = `# a comment\n\n${RECOVERY_IMAGE}\n`;

/** Renders with these recovery settings; `text` is null when it was refused. */
function renderRecovery(
  settings,
  { environment = "staging", approved = APPROVED } = {}
) {
  const directory = mkdtempSync(join(tmpdir(), "delivery-env-pitr-"));
  try {
    const { env, config, destination } = fixture(directory);
    for (const key of [
      "PITR_ENABLED",
      "PITR_POSTGRES_IMAGE",
      ...Object.keys(PITR_SETTINGS),
    ])
      env[key] = undefined;
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        "ENVIRONMENT=staging",
        `ENVIRONMENT=${environment}`
      )
    );
    const script =
      approved === null
        ? "scripts/production/render-env.py"
        : renderScriptApproving(directory, approved);
    const result = spawnSync("python3", [script, config, destination], {
      env: { ...env, ...settings },
      encoding: "utf8",
    });
    return {
      text: result.status === 0 ? readFileSync(destination, "utf8") : null,
      stderr: result.stderr,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const RECOVERY_ON = { ...PITR_SETTINGS, PITR_ENABLED: "true" };
// Compose reads a doubled dollar sign as one.
const renderedValue = (value) => JSON.stringify(value.replaceAll("$", "$$$$"));

test("recovery off: the rendered file is the same with and without its settings", () => {
  for (const environment of ["staging", "production"]) {
    const { text, stderr } = renderRecovery(
      {},
      { environment, approved: null }
    );
    assert.ok(text, stderr);
    assert.equal(text.includes("PITR"), false);
    for (const [off, approved] of [
      [{ PITR_ENABLED: "" }],
      [{ PITR_ENABLED: "false" }],
      [PITR_SETTINGS],
      [{ ...PITR_SETTINGS, PITR_ENABLED: "" }],
      [{ ...PITR_SETTINGS, PITR_ENABLED: "false" }],
      [{ PITR_ENABLED: "false", PITR_WALG_GENERATION: "not-one" }],
      [{ PITR_ENABLED: "false" }, "not an image\n"],
    ])
      assert.equal(renderRecovery(off, { environment, approved }).text, text);
  }
});

test("recovery on: the switch, the approved image and six settings are added, nothing else changes", () => {
  const off = renderRecovery({}).text;
  const { text, stderr } = renderRecovery(RECOVERY_ON);
  assert.ok(text, stderr);
  const wanted = { ...RECOVERY_ON, PITR_POSTGRES_IMAGE: RECOVERY_IMAGE };
  const added = text.split("\n").filter((line) => line.startsWith("PITR_"));
  // The exact lines core.sh looks for.
  assert.deepEqual(
    added.sort(),
    Object.entries(wanted)
      .map(([key, value]) => `${key}=${renderedValue(value)}`)
      .sort()
  );
  assert.equal(
    text
      .split("\n")
      .filter((line) => !line.startsWith("PITR_"))
      .join("\n"),
    off
  );
});

test("recovery on: a setting cannot choose the image", () => {
  const other = RECOVERY_IMAGE.replace("ccc", "ddd");
  const { text, stderr } = renderRecovery({
    ...RECOVERY_ON,
    PITR_POSTGRES_IMAGE: other,
  });
  assert.ok(text, stderr);
  assert.ok(text.includes(`PITR_POSTGRES_IMAGE="${RECOVERY_IMAGE}"\n`));
  assert.equal(text.includes(other), false);
});

const NOT_APPROVED = {
  "no image": "# none yet\n",
  "an empty file": "",
  "two images": `${RECOVERY_IMAGE}\n${RECOVERY_IMAGE.replace("ccc", "ddd")}\n`,
  "a tag": "ghcr.io/barrels-grenada/postgres-walg:18.7-walg3.0.10\n",
  "an image of another owner": `ghcr.io/someone/postgres-walg@sha256:${"c".repeat(64)}\n`,
  "another image": `postgres:18@sha256:${"c".repeat(64)}\n`,
  "text after the digest": `${RECOVERY_IMAGE} # note\n`,
  "a Windows line end": `${RECOVERY_IMAGE}\r\n`,
  "an image after a carriage return": `# note\r${RECOVERY_IMAGE}\n`,
  "an image after a form feed": `# note\f${RECOVERY_IMAGE}\n`,
  "an image after a Unicode line break": `# note\u2028${RECOVERY_IMAGE}\n`,
  "a zero byte in a comment": `# note\u0000\n${RECOVERY_IMAGE}\n`,
  "a tab in a comment": `# note\t\n${RECOVERY_IMAGE}\n`,
};
for (const [label, approved] of Object.entries(NOT_APPROVED)) {
  test(`recovery on is refused while the reviewed file holds ${label}`, () => {
    const { text, stderr } = renderRecovery(
      { ...RECOVERY_ON, PITR_POSTGRES_IMAGE: RECOVERY_IMAGE },
      { approved }
    );
    assert.equal(text, null);
    assert.ok(stderr.includes("recovery-image.txt"), stderr);
  });
}

test("recovery on: a public key pasted with real line breaks is written on one line", () => {
  const pasted = PITR_SETTINGS.PITR_WALG_PGP_PUBLIC_KEY.replaceAll("\\n", "\n");
  for (const key of [pasted, pasted.replaceAll("\n", "\r\n"), pasted.trim()]) {
    const { text, stderr } = renderRecovery({
      ...RECOVERY_ON,
      PITR_WALG_PGP_PUBLIC_KEY: key,
    });
    assert.ok(text, stderr);
    assert.ok(
      text.includes(
        `PITR_WALG_PGP_PUBLIC_KEY=${renderedValue(PITR_SETTINGS.PITR_WALG_PGP_PUBLIC_KEY)}`
      )
    );
  }
});

const PRIVATE_KEY = PITR_SETTINGS.PITR_WALG_PGP_PUBLIC_KEY.replaceAll(
  "PUBLIC",
  "PRIVATE"
);
const REFUSED_RECOVERY = {
  "an unknown switch value": ["PITR_ENABLED", "yes"],
  "a switch in capitals": ["PITR_ENABLED", "TRUE"],
  "a generation without a number": ["PITR_WALG_GENERATION", "gen-one"],
  "generation zero": ["PITR_WALG_GENERATION", "g0"],
  "the other environment's archive": [
    "PITR_WALG_S3_PREFIX",
    "s3://test-bucket/production/pitr",
  ],
  "a prefix with a trailing slash": [
    "PITR_WALG_S3_PREFIX",
    "s3://test-bucket/staging/pitr/",
  ],
  "an endpoint that is not R2": [
    "PITR_R2_ENDPOINT",
    "https://r2.cloudflarestorage.com.example.invalid",
  ],
  "an endpoint without TLS": [
    "PITR_R2_ENDPOINT",
    PITR_SETTINGS.PITR_R2_ENDPOINT.replace("https", "http"),
  ],
  "a private key": ["PITR_WALG_PGP_PUBLIC_KEY", PRIVATE_KEY],
  "a private key after the public one": [
    "PITR_WALG_PGP_PUBLIC_KEY",
    PITR_SETTINGS.PITR_WALG_PGP_PUBLIC_KEY + PRIVATE_KEY,
  ],
  "a cut-off public key": [
    "PITR_WALG_PGP_PUBLIC_KEY",
    PITR_SETTINGS.PITR_WALG_PGP_PUBLIC_KEY.slice(0, 60),
  ],
};
for (const [label, [key, value]] of Object.entries(REFUSED_RECOVERY)) {
  test(`recovery on refuses ${label} and never prints it`, () => {
    const { text, stderr } = renderRecovery({ ...RECOVERY_ON, [key]: value });
    assert.equal(text, null);
    assert.ok(stderr.includes(key), stderr);
    assert.equal(stderr.includes(value), false);
  });
}

test("recovery on refuses each missing setting by name", () => {
  for (const key of Object.keys(PITR_SETTINGS)) {
    const { text, stderr } = renderRecovery({ ...RECOVERY_ON, [key]: "" });
    assert.equal(text, null, key);
    assert.ok(stderr.includes(key), stderr);
  }
});

test("recovery on in production accepts only production's archive", () => {
  const environment = "production";
  assert.equal(renderRecovery(RECOVERY_ON, { environment }).text, null);
  const { text, stderr } = renderRecovery(
    { ...recoverySettings(environment), PITR_ENABLED: "true" },
    { environment }
  );
  assert.ok(text, stderr);
});
