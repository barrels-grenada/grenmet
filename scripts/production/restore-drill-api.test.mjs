import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  API,
  apiRunCommand,
  databaseRun,
  drillRun,
  fail,
  python,
  removedApi,
  removedDatabase,
  removedNetwork,
  valuesOf,
} from "./restore-drill-kit.mjs";

test("restoring and checking the databases stops at a time limit", () => {
  for (const options of [
    { env: { FAKE_SLOW_RESTORE: "30" } },
    { env: { FAKE_HEALTH: "never" }, flags: API },
  ]) {
    const started = Date.now();
    const run = drillRun({ ...options, limits: { RESTORE_SECONDS: 4 } });
    if (
      run.code === 0 ||
      !run.stdout.includes(
        "Restoring and checking the databases took longer"
      ) ||
      !removedDatabase(run) ||
      Date.now() - started > 25_000
    ) {
      fail(run.stdout + run.stderr);
    }
  }
  python("assert drill.RESTORE_SECONDS == 30 * 60");
});

test("without --api-check the drill never touches an API container", () => {
  const run = drillRun();
  if (run.code !== 0) {
    fail(run.stdout + run.stderr);
  }
  if (apiRunCommand(run) || run.argv.some((a) => a[0] === "network")) {
    fail("API check ran without the flag");
  }
  if (!run.stdout.includes("Not yet verified: starting the API")) {
    fail("summary changed");
  }
  if ("api_checks" in run.result || "health" in run.result.timings) {
    fail("result file changed");
  }
});

test("the API container runs what its image runs", () => {
  for (const [config, expected] of [
    ['[["/start"], ["--port", "8000"]]', "/start --port 8000"],
    ['[["/start"], null]', "/start"],
  ]) {
    const start = apiRunCommand(
      drillRun({ flags: API, env: { FAKE_IMAGE_COMMAND: config } })
    );
    if (!start.join(" ").endsWith(` ${expected}`)) {
      fail(start.join(" "));
    }
  }
  const run = drillRun({
    flags: API,
    env: { FAKE_IMAGE_COMMAND: "[null, null]" },
  });
  if (
    run.code === 0 ||
    !run.stdout.includes("The API image names no command")
  ) {
    fail(run.stdout);
  }
});

test("with the API check the database is only on the drill's internal network", () => {
  const run = drillRun({ flags: API });
  const created = run.argv.findIndex(
    (a) => a[0] === "network" && a[1] === "create" && a.includes("--internal")
  );
  const network = run.argv[created].at(-1);
  const start = databaseRun(run);
  if (
    JSON.stringify(valuesOf(start, "--network")) !==
      JSON.stringify([network]) ||
    valuesOf(start, "--network-alias")[0] !== "drill-db" ||
    valuesOf(apiRunCommand(run), "--network")[0] !== network
  ) {
    fail(start.join(" "));
  }
  if (created > run.argv.indexOf(start)) {
    fail("the network was created after the database");
  }
  if (
    valuesOf(run.argv[created], "--opt")[0] !==
    "com.docker.network.bridge.gateway_mode_ipv4=isolated"
  ) {
    fail("the host has an address on the drill's network");
  }
  if (run.argv.some((a) => a[0] === "network" && a[1] === "connect")) {
    fail("a container was connected to a second network");
  }
});

test("--api-check requires an image", () => {
  const run = spawnSync(
    "python3",
    [
      "scripts/production/restore-drill.py",
      "production",
      "--heads",
      "x",
      "--api-check",
    ],
    { encoding: "utf8" }
  );
  if (run.status === 0 || !run.stderr.includes("--api-image")) {
    fail("flag accepted without an image");
  }
});

test("a healthy API passes, records phase timings and is removed", () => {
  const run = drillRun({ flags: API });
  if (run.code !== 0) {
    fail(run.stdout + run.stderr);
  }
  for (const phase of ["api_start", "health", "authenticated_reads"]) {
    if (!(phase in run.result.timings)) {
      fail(`missing timing ${phase}`);
    }
  }
  const statuses = run.result.api_checks.map((c) => c.status);
  if (!statuses.length || statuses.some((s) => s !== "pass")) {
    fail(JSON.stringify(run.result.api_checks));
  }
  if (!(removedApi(run) && removedNetwork(run))) {
    fail("API container or network left behind");
  }
  const api = apiRunCommand(run);
  if (!(api.includes("--pull") && api.includes("never"))) {
    fail("API image must never be pulled by the drill");
  }
  if (!run.argv.some((a) => a[0] === "network" && a.includes("--internal"))) {
    fail("network must be internal");
  }
  if (api.some((x) => ["-v", "--volume", "-p", "--mount"].includes(x))) {
    fail("API must not mount volumes or publish ports");
  }
  for (const variable of [
    "SECRET_KEY",
    "EREGISTER_DATABASE_URL",
    "WXWATCH_DATABASE_URL",
  ]) {
    if (!(variable in run.passedEnv)) {
      fail(`API missing ${variable}`);
    }
  }
  if ("WXPRODUCTS_DATABASE_URL" in run.passedEnv) {
    fail("a database that was not restored was configured");
  }
});

test("an unhealthy API fails the drill and still removes everything", () => {
  const run = drillRun({
    flags: [...API, "--api-timeout", "1"],
    env: { FAKE_HEALTH: "never" },
  });
  if (run.code === 0 || !run.stdout.includes("API check health")) {
    fail("unhealthy API passed");
  }
  if (!(removedApi(run) && removedNetwork(run))) {
    fail("cleanup skipped on failure");
  }
  if ("authenticated_reads" in run.result.timings) {
    fail("reads ran against an unhealthy API");
  }
});

test("an exited container fails fast and a refused start is redacted", () => {
  const exited = drillRun({ flags: API, env: { FAKE_EXITED: "1" } });
  if (exited.code === 0 || !exited.stdout.includes("exited before")) {
    fail("exited API passed");
  }
  const refused = drillRun({ flags: API, env: { FAKE_RUN_FAILS: "hunter2" } });
  if (
    refused.code === 0 ||
    !refused.stdout.includes("docker exited with 125")
  ) {
    fail(refused.stdout);
  }
  if ((refused.stdout + refused.stderr).includes("hunter2")) {
    fail("start failure leaked tool output");
  }
  if (!(removedApi(refused) && removedNetwork(refused))) {
    fail("cleanup skipped after a failed start");
  }
});

test("an API that stops during the reads says why", () => {
  for (const [env, said] of [
    [
      { FAKE_TOKEN_KILLED: "1" },
      "docker exited with 137 (probably over its 1g memory limit)",
    ],
    [
      { FAKE_TOKEN_KILLED: "1", FAKE_STOPS_AT: "DRILL_USER_ID" },
      "docker exited with 137 (container stopped: exit 1)",
    ],
    [
      { FAKE_STOPS_AT: "DRILL_TOKEN", FAKE_ENDED: "137 true" },
      "no more answers (container stopped: exit 137; probably over its 1g memory limit)",
    ],
  ]) {
    const run = drillRun({ flags: API, env });
    if (run.code === 0 || !run.stdout.includes(said)) {
      fail(run.stdout);
    }
  }
});

test("a time limit or a signal goes to the cleanup without asking Docker why", () => {
  python(`
import os, time
api = object.__new__(drill.ApiUnderTest)
api.name = "api"
asked = []
api.running = lambda: asked.append(1) or False
api.why_it_stopped = lambda: "exit 1"
drill.start_time_limit(60, "This")
drill.clean_up_when_stopped()
for number, said in (
    (drill.signal.SIGALRM, "This took longer than 1 minutes"),
    (drill.signal.SIGTERM, "stopped by SIGTERM"),
):
    try:
        os.kill(os.getpid(), number)
        time.sleep(5)
    except (OSError, RuntimeError) as error:
        assert api.explain(error).endswith(said), api.explain(error)
    else:
        raise AssertionError(said)
drill.signal.alarm(0)
assert asked == []
`);
});

test("why the API failed is only said of the API, and never stops the drill", () => {
  python(`
api = object.__new__(drill.ApiUnderTest)
api.name = "api"
api.running = lambda: True
def killed(name):
    return drill.subprocess.CalledProcessError(137, ["docker", "exec", name, "psql"])
assert api.explain(killed("database")) == "docker exited with 137"
assert "probably over its" in api.explain(killed("api"))
def too_much():
    raise RuntimeError("docker wrote more than 4 MiB of output")
api.running = lambda: False
api.why_it_stopped = too_much
assert api.explain(killed("api")) == "docker exited with 137"
`);
});

const API_LOG_WORDS = /hunter2|someone|psycopg|undefined/iu;

test("a stopped API says why without repeating its log", () => {
  const log = [
    '{"message": "failed\\nValueError: hunter2", "level": "ERROR"}',
    "sqlalchemy.exc.ProgrammingError: (psycopg.errors.UndefinedTable) hunter2",
    "DETAIL:  Key (email)=(someone@example.com) HUNTER2_SECRET Hunter2Error",
    "EMAIL_HASH_PEPPER is required [input_value='hunter2']",
  ].join("\n");
  const run = drillRun({
    flags: API,
    env: { FAKE_EXITED: "1", FAKE_API_LOG: log, FAKE_ENDED: "1 true" },
  });
  const said = run.stdout + run.stderr;
  if (
    run.code === 0 ||
    !said.includes(
      "exited before it became healthy (exit 1; probably over its 1g memory limit; " +
        "errors: ValueError, ProgrammingError; settings named: EMAIL_HASH_PEPPER)"
    )
  ) {
    fail(said);
  }
  if (API_LOG_WORDS.test(said)) {
    fail("the API's log reached the drill's log");
  }
  const killed = drillRun({
    flags: API,
    env: { FAKE_EXITED: "1", FAKE_ENDED: "137 false" },
  });
  if (!killed.stdout.includes("(exit 137; probably over its 1g")) {
    fail(killed.stdout);
  }
  const quiet = drillRun({ flags: API, env: { FAKE_EXITED: "1" } });
  if (!quiet.stdout.includes("became healthy (exit 1)")) {
    fail(quiet.stdout);
  }
});

test("no superuser to authenticate as is a failure", () => {
  const run = drillRun({ flags: API, env: { FAKE_SUPERUSER: "no" } });
  if (run.code === 0 || !run.stdout.includes("no active superuser")) {
    fail("missing superuser passed");
  }
  if (!removedApi(run)) {
    fail("API left behind");
  }
});

test("a non-200 read fails and names only the path and code", () => {
  const run = drillRun({
    flags: API,
    env: { FAKE_BAD_PATH: "/api/v1/events" },
  });
  if (
    run.code === 0 ||
    !run.stdout.includes("GET /api/v1/events/listings?limit=1") ||
    !run.stdout.includes("expected 200, got 500")
  ) {
    fail(run.stdout);
  }
  const failed = run.result.api_checks.filter((c) => c.status === "fail");
  if (failed.length !== 1) {
    fail("only the bad endpoint should fail");
  }
});

test("no secret, token or user email reaches output, results or a command line", () => {
  const run = drillRun({ flags: API });
  const everything = run.stdout + run.stderr + JSON.stringify(run.result);
  const commandLines = JSON.stringify(run.argv);
  const secretValues = Object.values(run.passedEnv).filter(
    (value) => value.length > 8
  );
  if (secretValues.length < 4) {
    fail("fake docker saw no secrets");
  }
  for (const value of [...secretValues, "fake.jwt.value"]) {
    if (everything.includes(value)) {
      fail("a secret or token reached the output");
    }
    if (commandLines.includes(value)) {
      fail("a secret or token reached a command line");
    }
  }
  if (everything.includes("restore-drill@example.com")) {
    fail("an email address reached the output");
  }
});

test("every API check path is a documented authenticated GET", () => {
  python(`
import json
paths = json.load(open("apps/api/fastapi/openapi.json"))["paths"]
for item in drill.API_READ_PATHS:
    path = item.split("?")[0]
    assert "get" in paths[path], path
    assert paths[path]["get"].get("security"), path
    assert not any(p.get("required") for p in paths[path]["get"].get("parameters", [])), path
assert set(drill.API_DATABASE_VARIABLES.values()) == {
    "wxproducts", "wxwatch", "eregister", "janitorial", "transport"}
`);
});

test("the read script prints only paths and status codes", () => {
  python(`
import http.server, json, os, subprocess, threading
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok = self.headers.get("Authorization") == "Bearer secret-token" and "bad" not in self.path
        self.send_response(200 if ok else 403)
        self.end_headers()
        self.wfile.write(b"private row contents")
    def log_message(self, *args): pass
server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
script = drill.API_READ_SCRIPT.replace(str(drill.API_PORT), str(server.server_port))
out = subprocess.run(["python3", "-c", script], capture_output=True, text=True, check=True,
    env={**os.environ, "DRILL_TOKEN": "secret-token", "DRILL_PATHS": json.dumps(["/ok?x=1", "/bad"])}).stdout
rows = [json.loads(line) for line in out.splitlines()]
assert rows == [{"path": "/ok?x=1", "status": 200}, {"path": "/bad", "status": 403}], rows
assert "secret-token" not in out and "private" not in out
`);
});

test("the summary lists each API check and drops the not-verified note", () => {
  python(`
checks = [{"name": "health", "status": "pass", "detail": "ok"},
          {"name": "GET /x", "status": "fail", "detail": "expected 200, got 500"}]
text, passed = drill.render_summary("production", {}, {"api_start": 1.0}, 7200, ["p"], checks)
assert "| health | pass | ok |" in text and "expected 200, got 500" in text
assert "Not yet verified" not in text and not passed
`);
});
