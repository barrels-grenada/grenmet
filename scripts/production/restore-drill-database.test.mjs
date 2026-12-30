import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  API,
  DATABASES,
  databaseRun,
  drillRun,
  fail,
  python,
  removedApi,
  removedDatabase,
  removedNetwork,
  valuesOf,
} from "./restore-drill-kit.mjs";

test("the database container ends and removes itself when the drill was killed", () => {
  const start = databaseRun(drillRun());
  const image = start.findIndex((x) => x.startsWith("postgres:18@"));
  const [kill, seconds, script, server] = start.slice(image + 1);
  if (
    !start.includes("--rm") ||
    valuesOf(start, "--entrypoint")[0] !== "timeout" ||
    start.indexOf("--entrypoint") > image ||
    kill !== "--kill-after=30" ||
    `${script} ${server}` !== "docker-entrypoint.sh postgres"
  ) {
    fail(start.join(" "));
  }
  // Later than the drill's own limit, which says what happened.
  python(`assert drill.RESTORE_SECONDS < ${seconds} <= 60 * 60`);
});

test("the drill waits for the real server, not the image's setup server", () => {
  const run = drillRun();
  const asked = run.argv.filter((a) => a.includes("pg_isready"));
  const restored = run.argv.findIndex((a) => a.includes("createdb"));
  if (
    run.code !== 0 ||
    asked.length !== 2 ||
    asked.some((a) => valuesOf(a, "-h")[0] !== "127.0.0.1") ||
    run.argv.indexOf(asked[1]) > restored
  ) {
    fail(JSON.stringify(asked));
  }
});

test("a drill that is told to stop still removes everything and says why", () => {
  for (const [name, number] of [
    ["SIGINT", "2"],
    ["SIGTERM", "15"],
    ["SIGHUP", "1"],
  ]) {
    // The fake sends the signal while restoring, and again during every removal.
    const run = drillRun({
      flags: API,
      env: { FAKE_SIGNAL: number, FAKE_SLOW_RESTORE: "5" },
    });
    if (
      run.code !== 1 ||
      !run.stdout.includes(`stopped by ${name}`) ||
      !(removedDatabase(run) && removedNetwork(run))
    ) {
      fail(`${name}: ${run.code} ${run.stdout}${run.stderr}`);
    }
  }
});

test("a stop at cleanup still produces the failed report", () => {
  for (const [point, reason] of [
    ["entry", "stopped by SIGTERM"],
    ["alarm", "Restoring and checking the databases took longer"],
  ]) {
    const run = drillRun({
      flags: API,
      env: { FAKE_STOP_DURING_CLEANUP: point },
      limits: {},
    });
    if (!(removedApi(run) && removedDatabase(run) && removedNetwork(run))) {
      fail(`${point}: cleanup left a resource behind`);
    }
    if (
      run.code !== 1 ||
      run.stderr.includes("Traceback") ||
      run.result.passed !== false ||
      !run.stdout.includes("## Restore drill: FAILED") ||
      !run.stdout.includes(reason) ||
      !run.summary.includes("## Restore drill: FAILED") ||
      !run.summary.includes(reason)
    ) {
      fail(`${point}: ${run.code} ${run.stdout}${run.stderr}`);
    }
    if (Object.keys(run.result.databases).length !== DATABASES.length) {
      fail(`${point}: the report lost the restored database checks`);
    }
  }
});

test("cleanup exceptions produce a failed report and continue cleanup", () => {
  const run = drillRun({
    flags: API,
    env: { FAKE_CLEANUP_ERRORS: "1" },
    limits: {},
  });
  if (
    run.code !== 1 ||
    run.result.passed !== false ||
    Object.keys(run.result.databases).length !== DATABASES.length ||
    !removedDatabase(run) ||
    !removedNetwork(run) ||
    run.stderr.includes("Traceback") ||
    (run.stdout + run.stderr + run.summary).includes("fixture command")
  ) {
    fail(`${run.code} ${run.stdout}${run.stderr}`);
  }
  const expected = [
    "## Restore drill: FAILED",
    "fixture alarm disarm failed",
    "docker exited with 17",
  ];
  for (const summary of [run.stdout, run.summary]) {
    if (!expected.every((line) => summary.includes(line))) {
      fail(summary);
    }
  }
});

test("restore regression: cleanup catches malformed results and redacts timeouts", () => {
  for (const [error, detail] of [
    ["KeyError", "KeyError"],
    ["TypeError", "TypeError"],
    ["AttributeError", "AttributeError"],
    ["timeout", "timed out"],
  ]) {
    const run = drillRun({
      flags: API,
      env: { FAKE_CLEANUP_ERRORS: error },
      limits: {},
    });
    if (
      run.code !== 1 ||
      run.result.passed !== false ||
      !removedDatabase(run) ||
      !removedNetwork(run) ||
      run.stderr.includes("Traceback") ||
      (run.stdout + run.stderr + run.summary).includes("fixture command") ||
      !run.summary.includes("could not remove the API container") ||
      !run.summary.includes(detail)
    ) {
      fail(`${error}: ${run.code} ${run.stdout}${run.stderr}`);
    }
  }
});

test("restore regression: a swallowed stop fails the report and the next alarm interrupts", () => {
  for (const mode of ["alarm", "only"]) {
    const run = drillRun({
      flags: API,
      env: { FAKE_SWALLOWED_STOP: mode },
      limits: {},
    });
    if (
      run.code !== 1 ||
      run.result.passed !== false ||
      (run.result.api_checks === undefined) !== (mode === "alarm") ||
      !run.summary.includes("stopped by SIGTERM") ||
      !(removedApi(run) && removedDatabase(run) && removedNetwork(run))
    ) {
      fail(`${mode}: ${run.code} ${run.stdout}${run.stderr}`);
    }
  }
});

test("restore regression: a stop at the handoff to cleanup still writes a failed report", () => {
  const run = drillRun({
    flags: API,
    env: { FAKE_STOP_DURING_CLEANUP: "handoff" },
    limits: {},
  });
  if (
    run.code !== 1 ||
    run.result.passed !== false ||
    Object.keys(run.result.databases).length !== DATABASES.length ||
    !run.summary.includes("stopped by SIGTERM") ||
    !(removedApi(run) && removedDatabase(run) && removedNetwork(run))
  ) {
    fail(`${run.code} ${run.stdout}${run.stderr}`);
  }
});

const NOT_REMOVED = [
  /restore-drill-[0-9a-f]{8} was not removed.*docker rm -f -v/u,
  /restore-drill-api-[0-9a-f]{8} was not removed.*docker rm -f -v/u,
  /restore-drill-net-[0-9a-f]{8} was not removed.*docker network rm/u,
];

test("nothing cuts the cleanup short once it has begun", () => {
  python(`
import sys, tempfile, types
from pathlib import Path

order = []
def cleaned(work):
    def stop(name):
        def record():
            order.append(name if not work.exists() else "dumps still there")
            return [name + " left"]
        return record
    api = types.SimpleNamespace(stop=stop("api"), remove_network=stop("network"))
    postgres = types.SimpleNamespace(stop=stop("database"))
    return drill.clean_up(work, postgres, api)

drill.signal.alarm = lambda _: order.append("limit off")
said = cleaned(Path(tempfile.mkdtemp()))
assert order == ["limit off", "api", "database", "network"], order
assert said == ["api left", "database left", "network left"], said

# Docker removes nothing and the terminal is gone.
drill.CLEANUP_SECONDS = 0
class Gone:
    def write(self, _):
        raise BrokenPipeError
stderr, sys.stderr = sys.stderr, Gone()
said = drill.remove_container("restore-drill-x")
sys.stderr = stderr
assert len(said) == 1 and "was not removed" in said[0], said
`);
});

test("nohup still keeps the drill running when its terminal closes", () => {
  python(`
hangup, ignored = drill.signal.SIGHUP, drill.signal.SIG_IGN
drill.signal.signal(hangup, ignored)
drill.clean_up_when_stopped()
assert drill.signal.getsignal(hangup) == ignored
assert drill.signal.getsignal(drill.signal.SIGTERM) != drill.signal.SIG_DFL
`);
});

test("SIGQUIT follows the normal reported stop path", () => {
  python(`
drill.clean_up_when_stopped()
quit_signal = drill.signal.SIGQUIT
handler = drill.signal.getsignal(quit_signal)
assert callable(handler) and handler is drill.signal.getsignal(drill.signal.SIGTERM), handler
# Invoke the handler directly. The default OS action can write a core file.
try:
    handler(quit_signal, None)
except drill.StopNow as stop:
    assert str(stop) == "stopped by SIGQUIT", stop
else:
    raise AssertionError("SIGQUIT did not request an orderly stop")
`);
});

test("the drill warns about other work directories and leaves them in place", () => {
  const parent = mkdtempSync(join(tmpdir(), "drill-leftover-test-"));
  try {
    const earlier = ["restore-drill-left0001", "restore-drill-left0002"];
    for (const name of [...earlier, "restore-drill-ghcr"]) {
      mkdirSync(join(parent, name));
    }
    writeFileSync(join(parent, "restore-drill-file0001"), "synthetic file");
    symlinkSync(
      join(parent, earlier[0]),
      join(parent, "restore-drill-link0001")
    );
    const marker = join(parent, earlier[0], "test-dump");
    const invented = "synthetic leftover dump bytes";
    writeFileSync(marker, invented);

    const run = drillRun({ env: { TMPDIR: parent } });
    const warning = "Found 2 possible leftover restore drill work directories.";
    if (run.code !== 0 || run.stderr.split(warning).length !== 2) {
      fail(run.stdout + run.stderr);
    }
    const output = run.stdout + run.stderr + JSON.stringify(run.result);
    if (
      earlier.some((name) => output.includes(name)) ||
      output.includes(invented)
    ) {
      fail("the warning revealed a directory name or its contents");
    }
    if (
      readFileSync(marker, "utf8") !== invented ||
      !existsSync(join(parent, earlier[1]))
    ) {
      fail("the drill changed an earlier work directory");
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a fresh restore has no leftover work directory warning", () => {
  const run = drillRun();
  if (
    run.code !== 0 ||
    run.stderr.includes("possible leftover restore drill")
  ) {
    fail(run.stdout + run.stderr);
  }
});

test("a container or network that stays behind fails the drill and is named", () => {
  for (const FAKE_REMOVAL of ["stuck", "hangs", "unknown"]) {
    const run = drillRun({
      flags: API,
      env: { FAKE_REMOVAL },
      limits: { CLEANUP_SECONDS: 1 },
    });
    // "hangs" shows an empty list, but a removal that never ends proves nothing.
    if (
      run.code === 0 ||
      run.result.passed ||
      NOT_REMOVED.some(
        (text) => !(text.test(run.stdout) && text.test(run.stderr))
      )
    ) {
      fail(`${FAKE_REMOVAL}: ${run.stdout}${run.stderr}`);
    }
  }
});

test("a removal that Docker finishes a little later is no failure", () => {
  const run = drillRun({ flags: API, env: { FAKE_REMOVAL: "late" } });
  if (run.code !== 0 || !run.result.passed) {
    fail(run.stdout + run.stderr);
  }
});

test("a database that cannot be created is reported without the tool's words", () => {
  const run = drillRun({ env: { FAKE_CREATEDB_ERROR: "hunter2" } });
  if (run.code === 0 || !run.stdout.includes("docker exited with 1")) {
    fail(run.stdout);
  }
  if ((run.stdout + run.stderr).includes("hunter2") || !removedDatabase(run)) {
    fail("createdb's error was printed, or the database was left");
  }
});

// One step as it stands in the workflow: where it is, its text and its script.
function workflowStep(name) {
  const workflow = readFileSync(".github/workflows/restore-drill.yml", "utf8");
  const start = workflow.indexOf(`- name: ${name}\n`);
  const text = workflow.slice(start, workflow.indexOf("\n\n", start));
  const script = text.split("        run: |\n")[1].replace(/^ {10}/gmu, "");
  return { start, text, script };
}

test("a cancelled job's signal reaches the drill, not only the step's shell", () => {
  const work = mkdtempSync(join(tmpdir(), "drill-exec-"));
  try {
    const step = join(work, "step.sh");
    writeFileSync(step, workflowStep("Restore drill").script);
    writeFileSync(join(work, "python3"), "#!/bin/sh\necho $$\n", {
      mode: 0o755,
    });
    // The runner starts a step with `bash -e` and signals that process.
    const run = spawnSync("bash", ["-e", step], {
      encoding: "utf8",
      env: {
        PATH: `${work}:${process.env.PATH}`,
        DRILL_ENVIRONMENT: "production",
        DRILL_API_CHECK: "false",
        DRILL_PICK: "newest",
        DRILL_IMAGE: "image",
      },
    });
    if (run.status !== 0 || run.stdout.trim() !== String(run.pid)) {
      fail(`shell ${run.pid}, drill ${run.stdout}${run.stderr}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// The step that follows the drill, run against a `docker` that lists one container and
// one network until each was removed this many times. The calls with a number in
// `failing` end with an error.
function cleanupStep(containerTries, networkTries, failing = []) {
  const { start, text, script } = workflowStep(
    "Remove what a killed drill left"
  );
  if (
    start < workflowStep("Restore drill").start ||
    !text.includes("\n        if: always()\n        timeout-minutes: 5\n")
  ) {
    fail("the cleanup step must follow the drill, whatever its result");
  }
  const work = mkdtempSync(join(tmpdir(), "drill-cleanup-"));
  try {
    const log = join(work, "log");
    writeFileSync(log, "");
    writeFileSync(
      join(work, "docker"),
      `#!/usr/bin/env bash
echo "$*" >> "${log}"
[[ " ${failing.join(" ")} " != *" $(wc -l < "${log}") "* ]] || exit 1
case "$1 $2" in
  "ps --all") kind="rm " id=c1 tries=${containerTries} ;;
  "network ls") kind="network rm " id=n1 tries=${networkTries} ;;
  *) exit 1 ;;
esac
[[ "$(grep -c "^$kind.*$id" "${log}")" -ge "$tries" ]] || echo "$id"
`,
      { mode: 0o755 }
    );
    writeFileSync(join(work, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
    const run = spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: { PATH: `${work}:${process.env.PATH}`, GITHUB_RUN_ID: "77" },
    });
    return { ...run, log: readFileSync(log, "utf8").split("\n") };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("the workflow removes what a killed drill left, or fails", () => {
  const nothing = cleanupStep(0, 0);
  if (nothing.status !== 0 || nothing.log.some((x) => x.includes("rm "))) {
    fail(nothing.log.join("\n") + nothing.stderr);
  }
  const late = cleanupStep(2, 2);
  if (
    late.status !== 0 ||
    !late.log.includes("rm --force --volumes c1") ||
    !late.log.includes("network rm n1")
  ) {
    fail(late.log.join("\n") + late.stderr);
  }
  // Gone only after the last removal: it must look once more before it says otherwise.
  const last = cleanupStep(15, 15);
  if (last.status !== 0) {
    fail(last.log.join("\n") + last.stderr);
  }
  // Docker that does not answer at first, and one that never does.
  const slow = cleanupStep(1, 1, [1, 2, 3]);
  if (slow.status !== 0 || !slow.log.includes("network rm n1")) {
    fail(slow.log.join("\n") + slow.stderr);
  }
  const stuck = [
    cleanupStep(1000, 0),
    cleanupStep(0, 1000),
    cleanupStep(
      0,
      0,
      Array.from({ length: 100 }, (_, i) => i + 1)
    ),
    // An error in one of the two lists is not "nothing left".
    cleanupStep(1000, 0, [1]),
    cleanupStep(0, 1000, [2]),
  ];
  for (const run of stuck) {
    if (run.status !== 1 || !run.stderr.includes("may still be on the host")) {
      fail(run.log.join("\n") + run.stderr);
    }
  }
  // It looks only for this run's label, which the drill puts on all it creates.
  const listed = [late, ...stuck]
    .flatMap((run) => run.log)
    .filter((x) => x.includes("--filter"));
  if (
    listed.some((x) => !x.endsWith("label=gd.barrels.restore-drill=77")) ||
    listed.length < 4
  ) {
    fail(listed.join("\n"));
  }
  const run = drillRun({ flags: API, env: { GITHUB_RUN_ID: "77" } });
  const created = run.argv.filter(
    (a) => a[0] === "run" || (a[0] === "network" && a[1] === "create")
  );
  if (
    created.length !== 3 ||
    created.some(
      (a) => valuesOf(a, "--label")[0] !== "gd.barrels.restore-drill=77"
    )
  ) {
    fail(JSON.stringify(created));
  }
});
