// Renders each environment's real Compose model in CI with synthetic secrets, so a
// scope, image or required-secret mistake fails before any runner delivery. The
// host-side checks in core.sh still run against live credentials.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  appServices,
  migrationServices,
  validateComposeScope,
  webImages,
} from "../ci/release-scope.mjs";
import {
  RECOVERY_IMAGE,
  recoverySettings,
  renderScriptApproving,
} from "./recovery-fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dockerDir = join(root, "infra/docker");
const renderScript = join(root, "scripts/production/render-env.py");
const PLACEHOLDER = "ci-placeholder-";
const IMAGE_TAG = /:(staging|production)-sha-[0-9a-f]{40}$/u;
const NO_ENVIRONMENT = /ENVIRONMENT required/u;
const SHARED_API_SERVICES = ["api", "worker", "nhc-worker", "prestart"];

// Keys whose format render-env.py validates need a well-formed synthetic value.
const FORMATTED_VALUES = {
  CORE_POSTGRES_IMAGE: `postgres:17@sha256:${"a".repeat(64)}`,
  CORE_REDIS_IMAGE: `redis:7-alpine@sha256:${"b".repeat(64)}`,
  CORE_PRIVATE_IP: "10.0.0.5",
  DEPLOY_IMAGE_TAG: `sha-${"c".repeat(40)}`,
  // Staging-only Adminer basic auth: htpasswd bcrypt lines.
  ADMINER_BASIC_AUTH_USERS: `dba:$2y$05$${"e".repeat(53)}`,
  // Production refuses to render without the bot check (#2665).
  TURNSTILE_ENABLED: "true",
  TURNSTILE_SECRET_KEY: "turnstile-test-secret-01",
  AUTH_TURNSTILE_SECRET_KEY: "auth-turnstile-test-secret-01",
};

const baseEnvironment = Object.fromEntries(
  ["PATH", "HOME", "DOCKER_CONFIG", "XDG_CONFIG_HOME", "TMPDIR"]
    .filter((key) => process.env[key])
    .map((key) => [key, process.env[key]])
);

const dockerAvailable =
  spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;

function requiredSecretNames() {
  const result = spawnSync(
    "python3",
    [
      "-c",
      "import importlib.util, json, sys; s = importlib.util.spec_from_file_location('r', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps(m.REQUIRED_SECRETS))",
      renderScript,
    ],
    { encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const secretNames = requiredSecretNames();

function syntheticSecrets(omit) {
  const secrets = Object.fromEntries(
    secretNames.map((name) => [name, `${PLACEHOLDER}${name}`.padEnd(40, "x")])
  );
  Object.assign(secrets, FORMATTED_VALUES);
  // Staging's only gate is Cloudflare Access, so it renders only with the origin gate on.
  secrets.CLOUDFLARE_PROXY_ENABLED = "true";
  secrets.CLOUDFLARE_ORIGIN_SECRET = "0123456789abcdef".repeat(4);
  if (omit) delete secrets[omit];
  return secrets;
}

function render(
  environment,
  directory,
  omit,
  extra = {},
  script = renderScript
) {
  const destination = join(directory, `${environment}.env.local`);
  const result = spawnSync(
    "python3",
    [script, `${environment}.env`, destination],
    {
      cwd: dockerDir,
      env: { ...baseEnvironment, ...syntheticSecrets(omit), ...extra },
      encoding: "utf8",
    }
  );
  return { result, destination };
}

function composeConfig(environment, rendered, overlays = [], extra = {}) {
  return spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      `${environment}.env`,
      "--env-file",
      rendered,
      "-f",
      "docker-compose.deploy.yml",
      ...overlays.flatMap((file) => ["-f", file]),
      "-p",
      "preflight",
      "config",
      "--format",
      "json",
    ],
    { cwd: dockerDir, env: { ...baseEnvironment, ...extra }, encoding: "utf8" }
  );
}

function composeModel(environment, rendered, overlays = []) {
  const result = composeConfig(environment, rendered, overlays);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function withDirectory(callback) {
  const directory = mkdtempSync(join(tmpdir(), "deploy-preflight-"));
  try {
    return callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const skip = dockerAvailable
  ? false
  : "docker compose is unavailable; CI runs this check";

test("CI must be able to render the deployment model", () => {
  if (process.env.CI) assert.ok(dockerAvailable, "docker compose is required");
});

test("Compose refuses an empty ENVIRONMENT, which would hold production mail", {
  skip,
}, () => {
  withDirectory((directory) => {
    const { destination } = render("production", directory);
    const result = composeConfig("production", destination, [], {
      ENVIRONMENT: "",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, NO_ENVIRONMENT);
  });
});

for (const environment of ["staging", "production"]) {
  test(`${environment} deployment model matches the release registry`, {
    skip,
  }, () => {
    withDirectory((directory) => {
      const { result, destination } = render(environment, directory);
      assert.equal(result.status, 0, result.stderr);
      const model = composeModel(environment, destination);
      validateComposeScope(model);

      const services = model.services;
      for (const name of appServices)
        assert.ok(services[name].healthcheck, `${name} has no healthcheck`);
      for (const name of migrationServices)
        assert.ok(services[name], `${name} is missing`);

      for (const image of webImages) {
        const name =
          image.app === "cms-migrate" ? "cms-migrate" : `web-${image.app}`;
        const reference = services[name].image;
        assert.ok(
          reference.startsWith("ghcr.io/") &&
            reference.includes(`barrelsgd-${image.image}:`),
          `${name} does not use ${image.image}: ${reference}`
        );
        assert.match(reference, IMAGE_TAG);
        assert.ok(reference.includes(`:${environment}-sha-`));
      }

      const apiImages = new Set(
        SHARED_API_SERVICES.map((name) => services[name].image)
      );
      assert.equal(apiImages.size, 1, "API and workers must share one image");
      assert.match([...apiImages][0], IMAGE_TAG);
    });
  });

  test(`${environment} scope validation rejects a missing or unregistered service`, {
    skip,
  }, () => {
    withDirectory((directory) => {
      const { destination } = render(environment, directory);
      const model = composeModel(environment, destination);
      for (const name of appServices) {
        const { [name]: _removed, ...rest } = model.services;
        assert.throws(() => validateComposeScope({ services: rest }), name);
      }
      assert.throws(() =>
        validateComposeScope({ services: { ...model.services, surface: {} } })
      );
    });
  });
}

// The PostgreSQL 17 to 18 switch as Compose really renders it
// (docs/operations/postgres-18-upgrade.md): the committed volume stays on 17 at the
// old mount until both GitHub variables move, then the new volume mounts where 18
// keeps its data.
const POSTGRES_18 = `postgres:18@sha256:${"f".repeat(64)}`;
const COMMITTED_VOLUME = {
  staging: "grenmet-staging_pgdata-staging",
  production: "grenmet_pgdata",
};

function databaseMount(model) {
  const mounts = model.services.db.volumes.filter(
    (mount) => mount.source === "pgdata"
  );
  assert.equal(mounts.length, 1);
  return { target: mounts[0].target, volume: model.volumes.pgdata.name };
}

for (const environment of ["staging", "production"]) {
  test(`${environment} keeps the 17 volume and mount until the image and volume switch together`, {
    skip,
  }, () => {
    withDirectory((directory) => {
      const before = render(environment, directory);
      assert.equal(before.result.status, 0, before.result.stderr);
      assert.deepEqual(
        databaseMount(composeModel(environment, before.destination)),
        {
          target: "/var/lib/postgresql/data",
          volume: COMMITTED_VOLUME[environment],
        }
      );
    });
    withDirectory((directory) => {
      const volume = `${environment === "production" ? "grenmet" : "grenmet-staging"}_pgdata18`;
      const after = render(environment, directory, null, {
        CORE_POSTGRES_IMAGE: POSTGRES_18,
        CORE_PGDATA_VOLUME: volume,
      });
      assert.equal(after.result.status, 0, after.result.stderr);
      const model = composeModel(environment, after.destination);
      assert.deepEqual(databaseMount(model), {
        target: "/var/lib/postgresql",
        volume,
      });
      assert.equal(model.services.db.image, POSTGRES_18);
    });
    withDirectory((directory) => {
      // Only the image moved: refused before Compose runs.
      const half = render(environment, directory, null, {
        CORE_POSTGRES_IMAGE: POSTGRES_18,
      });
      assert.notEqual(half.result.status, 0);
      assert.ok(half.result.stderr.includes("CORE_PGDATA_VOLUME"));
    });
  });
}

// The Cloudflare switch as Compose really renders it (docs/operations/cloudflare-proxy.md).
const VENDORED_RANGES = readFileSync(
  join(root, "infra/cloudflare/ip-ranges.txt"),
  "utf8"
)
  .split("\n")
  .filter((line) => line && !line.startsWith("#"));
const VISITOR_HOSTS = [
  "api",
  "web-gms",
  "web-mbia",
  "web-events",
  "web-bookings",
];
const ORIGIN_SECRET = "0123456789abcdef".repeat(4);
const GATE_RULE_LABEL = (environment) =>
  `traefik.http.routers.origin-gate${environment === "staging" ? "-staging" : ""}.rule`;
const DEPTH_LABEL = (environment) =>
  `traefik.http.middlewares.inflight-per-ip${environment === "staging" ? "-staging" : ""}.inflightreq.sourceCriterion.ipStrategy.depth`;

for (const environment of ["staging", "production"]) {
  for (const [switchValue, expected] of [
    [
      "",
      {
        forwarded: "--entrypoints.websecure.forwardedHeaders.insecure=false",
        acme: "--certificatesresolvers.letsencrypt.acme.tlschallenge=true",
        depth: "0",
        hops: "1",
        gate: "ClientIP(`255.255.255.255/32`)",
      },
    ],
    [
      "true",
      {
        forwarded: `--entrypoints.websecure.forwardedHeaders.trustedIPs=${VENDORED_RANGES.join(",")}`,
        acme: "--certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web",
        depth: "1",
        hops: "2",
        gate: `(${VENDORED_RANGES.map((range) => `ClientIP(\`${range}\`)`).join(" || ")}) && !Header(\`X-Barrels-Origin\`, \`${ORIGIN_SECRET}\`)`,
      },
    ],
  ]) {
    test(`${environment} Cloudflare switch "${switchValue || "unset"}" renders Traefik and every visitor host together`, {
      skip,
    }, () => {
      withDirectory((directory) => {
        const { result, destination } = render(environment, directory, null, {
          CLOUDFLARE_PROXY_ENABLED: switchValue,
          CLOUDFLARE_ORIGIN_SECRET: ORIGIN_SECRET,
        });
        if (environment === "staging" && switchValue !== "true") {
          // No password layer on staging: it must not render with the gate off.
          assert.notEqual(result.status, 0);
          assert.ok(
            result.stderr.includes(
              "CLOUDFLARE_PROXY_ENABLED must be true on staging"
            )
          );
          return;
        }
        assert.equal(result.status, 0, result.stderr);
        const { services } = composeModel(environment, destination);
        const command = services.proxy.command;
        const forwarded = command.filter((flag) =>
          flag.startsWith("--entrypoints.websecure.forwardedHeaders.")
        );
        assert.deepEqual(forwarded, [expected.forwarded]);
        const challenges = command.filter(
          (flag) =>
            flag.startsWith("--certificatesresolvers.letsencrypt.acme.") &&
            flag.includes("challenge")
        );
        assert.deepEqual(challenges, [expected.acme]);
        assert.equal(
          services.proxy.labels[DEPTH_LABEL(environment)],
          expected.depth
        );
        assert.equal(
          services.proxy.labels[GATE_RULE_LABEL(environment)],
          expected.gate
        );
        for (const name of VISITOR_HOSTS) {
          assert.equal(
            services[name].environment.VISITOR_IP_PROXY_HOPS,
            expected.hops,
            `${name} hops`
          );
          assert.ok(
            services[name].environment.TRUSTED_WEB_SECRET,
            `${name} secret`
          );
        }
      });
    });
  }
}

test("a missing required secret is rejected by name, without printing any value", () => {
  withDirectory((directory) => {
    for (const name of secretNames) {
      const { result } = render("staging", directory, name);
      assert.notEqual(result.status, 0, `${name} should be required`);
      assert.ok(result.stderr.includes(name), `${name} not named`);
      assert.equal(
        `${result.stdout}${result.stderr}`.includes(PLACEHOLDER),
        false,
        "a secret value was printed"
      );
    }
  });
});

test("every required secret is passed to the delivery step", () => {
  const workflow = readFileSync(
    join(root, ".github/workflows/deploy.yml"),
    "utf8"
  );
  for (const name of secretNames) {
    const passed = new RegExp(
      `^\\s+${name}: \\$\\{\\{ (secrets|vars)\\.`,
      "mu"
    );
    assert.match(workflow, passed, `${name} is not passed in deploy.yml`);
  }
});

// Point-in-time recovery (#2195, docs/operations/pitr.md) as Compose really merges it.
const RECOVERY_SWITCH =
  /^if (grep -\S+ '[^']+') runtime\/\.env\.local; then$/mu;

/** core.sh's own test of the rendered file, taken from the script. */
function deployTurnsRecoveryOn(rendered) {
  const [, command] = RECOVERY_SWITCH.exec(
    readFileSync(join(root, "scripts/production/core.sh"), "utf8")
  );
  const { status } = spawnSync("sh", ["-c", `${command} "$1"`, "sh", rendered]);
  assert.ok(status === 0 || status === 1);
  return status === 0;
}

/** The model of one deploy with these settings; the overlay as core.sh would load it. */
function recoveryModel(environment, extra) {
  return withDirectory((directory) => {
    const { result, destination } = render(
      environment,
      directory,
      undefined,
      extra,
      renderScriptApproving(directory, `${RECOVERY_IMAGE}\n`)
    );
    assert.equal(result.status, 0, result.stderr);
    const on = deployTurnsRecoveryOn(destination);
    const overlays = on ? ["docker-compose.pitr.yml"] : [];
    return { on, model: composeModel(environment, destination, overlays) };
  });
}

for (const environment of ["staging", "production"]) {
  test(`${environment}: recovery off leaves the deployment model as it was`, {
    skip,
  }, () => {
    const before = recoveryModel(environment, {});
    assert.equal(before.on, false);
    assert.equal(JSON.stringify(before.model).includes("PITR"), false);
    const settings = recoverySettings(environment);
    for (const extra of [settings, { ...settings, PITR_ENABLED: "false" }])
      assert.deepEqual(recoveryModel(environment, extra), before);
  });

  test(`${environment}: recovery on changes the database service only`, {
    skip,
  }, () => {
    const wanted = recoverySettings(environment);
    const { model: plain } = recoveryModel(environment, {});
    const { on, model } = recoveryModel(environment, {
      ...wanted,
      PITR_ENABLED: "true",
    });
    assert.equal(on, true);
    validateComposeScope(model);

    const { db: plainDb, ...plainServices } = plain.services;
    const { db, ...services } = model.services;
    assert.deepEqual(
      { ...model, services },
      { ...plain, services: plainServices }
    );
    const { image, command, environment: settings, ...rest } = db;
    const {
      image: _image,
      command: _command,
      environment: plainSettings,
      ...plainRest
    } = plainDb;
    // The same volume, mounts, network, limits and stop period.
    assert.deepEqual(rest, plainRest);
    assert.equal(image, RECOVERY_IMAGE);
    assert.ok(command.includes("archive_mode=on"));
    for (const [key, value] of Object.entries(plainSettings))
      assert.equal(settings[key], value, key);
    assert.equal(settings.WALG_PGP_KEY, wanted.PITR_WALG_PGP_PUBLIC_KEY);
    // Compose writes a dollar sign twice and reads it back from the lock file as one.
    assert.equal(
      settings.AWS_SECRET_ACCESS_KEY,
      wanted.PITR_R2_SECRET_ACCESS_KEY.replaceAll("$", "$$$$")
    );
    assert.equal(settings.AWS_ENDPOINT, wanted.PITR_R2_ENDPOINT);
    assert.equal(settings.PITR_WALG_S3_PREFIX, wanted.PITR_WALG_S3_PREFIX);
    assert.equal(settings.PITR_WALG_GENERATION, "g3");
  });
}
