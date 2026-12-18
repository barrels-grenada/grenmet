import assert from "node:assert/strict";
import test from "node:test";
import { CI_API_MAIL, CI_API_TIMEZONE, verifyManaged } from "./managed.mjs";

const LOCAL_REDIS_URL = /^redis:\/\/127\.0\.0\.1:\d+\/0$/u;
const PROJECT = /^grenmet-verify-[a-f0-9]{32}$/u;
function harness(failAt, address = "127.0.0.1:15432") {
  const calls = [];
  const messages = [];
  const run = (command, args, env, _capture, cleanup) => {
    calls.push({ command, args, env, cleanup });
    if (failAt?.(command, args))
      return Promise.reject(new Error("injected failure"));
    return Promise.resolve(args.includes("port") ? address : "");
  };
  return {
    calls,
    messages,
    options: {
      run,
      env: {
        POSTGRES_SERVER: "production.example",
        VERIFY_DB_BASE: "production",
      },
      inContainer: false,
      log: (m) => messages.push(m),
    },
  };
}
function assertCleanup(h) {
  const docker = h.calls.filter((c) => c.args[0] === "compose");
  const project = docker[0].args[2];
  assert.match(project, PROJECT);
  assert.ok(docker.every((c) => c.args[2] === project));
  const last = h.calls.at(-1);
  assert.ok(last.args.includes("down"));
  assert.equal(last.cleanup, true);
  return project;
}
test("success cleans up before reporting pass and overwrites application targets", async () => {
  const h = harness();
  await verifyManaged("release", h.options);
  assertCleanup(h);
  const backend = h.calls.find(
    (c) => c.args[0] === "scripts/verification/backend.sh"
  );
  assert.equal(backend.env.POSTGRES_SERVER, "127.0.0.1");
  assert.equal(backend.env.VERIFY_DB_BASE, "verification");
  assert.ok(h.messages.at(-1).startsWith("PASS:"));
});
test("extra arguments reach backend.sh, so ci:local can run the fuzz suite", async () => {
  const h = harness();
  await verifyManaged("backend", { ...h.options, backendArgs: ["-m", "fuzz"] });
  const backend = h.calls.find(
    (c) => c.args[0] === "scripts/verification/backend.sh"
  );
  assert.deepEqual(backend.args, [
    "scripts/verification/backend.sh",
    "-m",
    "fuzz",
  ]);
  const plain = harness();
  await verifyManaged("backend", plain.options);
  assert.deepEqual(
    plain.calls.find((c) => c.args[0] === "scripts/verification/backend.sh")
      .args,
    ["scripts/verification/backend.sh"]
  );
});
for (const stage of ["up", "backend.sh", "down"]) {
  test(`${stage} failure cannot report success and still attempts cleanup`, async () => {
    const h = harness((_command, args) =>
      args.some((a) => a === stage || a.endsWith(`/${stage}`))
    );
    await assert.rejects(verifyManaged("backend", h.options));
    assertCleanup(h);
    assert.ok(h.messages.every((m) => !m.startsWith("PASS:")));
  });
}
test("unsafe published address aborts before tests and cleans its own stack", async () => {
  const h = harness(undefined, "0.0.0.0:5432");
  await assert.rejects(verifyManaged("backend", h.options));
  assertCleanup(h);
  assert.ok(h.calls.every((c) => c.command !== "bash"));
});
test("missing tools and devcontainers fail before creating infrastructure", async () => {
  for (const inContainer of [false, true]) {
    const h = harness(() => true);
    await assert.rejects(
      verifyManaged("storage", { ...h.options, inContainer })
    );
    assert.ok(h.calls.every((c) => !c.args.includes("compose")));
  }
});
test("simultaneous invocations own different projects", async () => {
  const one = harness();
  const two = harness();
  await Promise.all([
    verifyManaged("backend", one.options),
    verifyManaged("backend", two.options),
  ]);
  assert.notEqual(assertCleanup(one), assertCleanup(two));
});

test("release stops on portfolio drift before provisioning databases", async () => {
  const h = harness(
    (command, args) => command === "pnpm" && args[0] === "docs:check-portfolio"
  );
  await assert.rejects(verifyManaged("release", h.options), {
    message: "injected failure",
  });
  assert.ok(h.calls.every((call) => !call.args.includes("up")));
  assert.ok(h.messages.every((message) => !message.startsWith("PASS:")));
});

test("release stops on collector failure before provisioning databases", async () => {
  const h = harness(
    (command, args) => command === "pnpm" && args[0] === "verify:collectors"
  );
  await assert.rejects(verifyManaged("release", h.options), {
    message: "injected failure",
  });
  assert.ok(h.calls.every((call) => !call.args.includes("up")));
  assert.ok(h.messages.every((message) => !message.startsWith("PASS:")));
});

test("with VERIFY_CI_ENV the backend run matches ci-api.yml: no Redis, CI's mail settings", async () => {
  const h = harness();
  h.options.env = {
    ...h.options.env,
    TZ: "America/La_Paz",
    VERIFY_CI_ENV: "1",
    REDIS_URL: "redis://inherited.example:6379/0",
  };
  await verifyManaged("backend", h.options);
  const up = h.calls.find((c) => c.args.includes("up"));
  assert.ok(up.args.includes("backend-db"));
  assert.ok(!up.args.includes("redis"), "no Redis container");
  assert.ok(
    !h.calls.some((c) => c.args.includes("port") && c.args.includes("redis"))
  );
  const backend = h.calls.find(
    (c) => c.args[0] === "scripts/verification/backend.sh"
  );
  assert.equal("REDIS_URL" in backend.env, false);
  assert.equal(backend.env.SMTP_HOST, CI_API_MAIL.SMTP_HOST);
  assert.equal(backend.env.EMAILS_FROM_EMAIL, CI_API_MAIL.EMAILS_FROM_EMAIL);
  assert.equal(backend.env.TZ, "UTC", "GitHub's runners are UTC");
  assert.equal(CI_API_TIMEZONE, "UTC");
  assert.equal(CI_API_MAIL.SMTP_HOST, "smtp.example.invalid");
  assert.equal(CI_API_MAIL.EMAILS_FROM_EMAIL, "test@example.com");
  assertCleanup(h);
});

test("without VERIFY_CI_ENV the backend run keeps its Redis", async () => {
  const h = harness();
  await verifyManaged("backend", h.options);
  const up = h.calls.find((c) => c.args.includes("up"));
  assert.ok(up.args.includes("redis"));
  const backend = h.calls.find(
    (c) => c.args[0] === "scripts/verification/backend.sh"
  );
  assert.match(backend.env.REDIS_URL, LOCAL_REDIS_URL);
});
