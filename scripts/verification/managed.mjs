import { randomUUID } from "node:crypto";

const LOOPBACK_PORT = /^127\.0\.0\.1:(\d+)$/u;
const SERVICES = {
  backend: ["backend-db", "redis"],
  storage: ["storage-db"],
  release: ["backend-db", "storage-db", "redis"],
};

// ci-api.yml's test-shard job sets no REDIS_URL, so the rate limiter and lockout
// count in each pytest process's memory, and pins these mail settings. With
// VERIFY_CI_ENV=1 (set by `pnpm ci:local` for the api and fuzz stages) the backend
// run matches that: no Redis container, no REDIS_URL, the same mail settings, UTC. A
// shared Redis database across the xdist workers made step-up and per-account
// limiter tests fail locally that pass in CI.
export const CI_API_MAIL = {
  SMTP_HOST: "smtp.example.invalid",
  EMAILS_FROM_EMAIL: "test@example.com",
};
// GitHub's runners are UTC. Run on a host in another zone (marcus100 and MARCUS200
// are UTC-4), nine step-up tests (hr payroll, baseline self-approval guard) fail
// with 403 step_up_required, so the CI-matching run pins UTC (checked 18 Dec 2026:
// 9 failed in the host zone, 25 passed with TZ=UTC).
export const CI_API_TIMEZONE = "UTC";

/** Test services to start: the CI-matching backend run needs no Redis. */
export function servicesFor(mode, env) {
  if (mode === "backend" && env.VERIFY_CI_ENV === "1") return ["backend-db"];
  return SERVICES[mode];
}

/** The environment backend.sh runs with; `redisPort` is undefined when Redis is not used. */
export function backendEnvironment(env, { postgresPort, redisPort }) {
  // Rebuilt without REDIS_URL (not set to undefined) for the CI-matching run.
  const inherited =
    redisPort === undefined
      ? Object.fromEntries(
          Object.entries(env).filter(([key]) => key !== "REDIS_URL")
        )
      : env;
  const merged = {
    ...inherited,
    ENVIRONMENT: "local",
    POSTGRES_SERVER: "127.0.0.1",
    POSTGRES_PORT: postgresPort,
    POSTGRES_USER: "verification",
    POSTGRES_PASSWORD: "test-only-password",
    POSTGRES_DB: "verification",
    VERIFY_DB_BASE: "verification",
    VERIFY_RUN_ID: randomUUID().replaceAll("-", ""),
    SECRET_KEY: "verification-only-secret-at-least-32-characters",
    FIRST_SUPERUSER: "admin@example.com",
    FIRST_SUPERUSER_PASSWORD: "verification-only-password",
    PROJECT_NAME: "Disposable verification",
  };
  if (redisPort === undefined) {
    Object.assign(merged, CI_API_MAIL, { TZ: CI_API_TIMEZONE });
  } else merged.REDIS_URL = `redis://127.0.0.1:${redisPort}/0`;
  return merged;
}

// The runner is injected so lifecycle tests exercise the real orchestration
// without requiring Docker or touching an existing service.
// `backendArgs` are passed on to pytest (for example `-m fuzz`).
export async function verifyManaged(
  mode,
  { run, inContainer, env, log, backendArgs = [] }
) {
  if (!Object.hasOwn(SERVICES, mode))
    throw new Error("Expected backend, storage or release");
  if (inContainer)
    throw new Error(
      "Run managed verification on the host, outside the devcontainer."
    );
  const project = `grenmet-verify-${randomUUID().replaceAll("-", "")}`;
  const compose = [
    "compose",
    "-p",
    project,
    "-f",
    "scripts/verification/compose.yml",
  ];
  async function port(service, containerPort) {
    const address = await run(
      "docker",
      [...compose, "port", service, containerPort],
      env,
      true
    );
    const match = LOOPBACK_PORT.exec(address ?? "");
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 65_535) {
      throw new Error("Expected a loopback-only test service port");
    }
    return match[1];
  }
  await run("docker", ["info"], env, true);
  await run("pnpm", ["--version"], env, true);
  if (mode !== "storage") await run("uv", ["--version"], env, true);
  if (mode !== "backend") await run("psql", ["--version"], env, true);
  if (mode === "release") {
    for (const check of [
      "verify:quick",
      "check:drift",
      "docs:check-links",
      "docs:check-portfolio",
      "test:guardrails",
      "test:delivery",
      "test:verification",
      "verify:collectors",
    ]) {
      await run("pnpm", [check], env);
    }
  }
  log(`Disposable test project: ${project}`);
  let failure;
  try {
    await run(
      "docker",
      [
        ...compose,
        "up",
        "-d",
        "--wait",
        "--wait-timeout",
        "120",
        ...servicesFor(mode, env),
      ],
      env
    );
    if (mode !== "storage") {
      const needsRedis = servicesFor(mode, env).includes("redis");
      await run(
        "bash",
        ["scripts/verification/backend.sh", ...backendArgs],
        backendEnvironment(env, {
          postgresPort: await port("backend-db", "5432"),
          redisPort: needsRedis ? await port("redis", "6379") : undefined,
        })
      );
    }
    if (mode !== "backend") {
      await run("bash", ["scripts/verification/storage.sh"], {
        ...env,
        STORAGE_TEST_POSTGRES_URL: `postgresql://verification:test-only-password@127.0.0.1:${await port("storage-db", "5432")}/postgres`,
      });
    }
  } catch (error) {
    failure = error;
  } finally {
    try {
      // Even a failed `up` may have created resources. Cleanup is restricted
      // to this UUID project, and is allowed to run after cancellation.
      await run(
        "docker",
        [...compose, "down", "--volumes", "--remove-orphans"],
        env,
        false,
        true
      );
    } catch (error) {
      failure = new AggregateError(
        failure ? [failure, error] : [error],
        `Cleanup failed for ${project}; inspect only this project.`
      );
    }
  }
  if (failure) throw failure;
  log(
    `PASS: ${mode} verification. Deployment and live integrations are separate checks.`
  );
}
