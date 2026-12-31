import assert from "node:assert/strict";
import test from "node:test";
import {
  DOMAINS,
  drillRun,
  NEXT_IMAGE,
  python,
  REHEARSE,
  rehearsalStart,
  rehearse,
  removedDatabase,
  removedNetwork,
  valuesOf,
  writeDay,
} from "./restore-drill-kit.mjs";

const migrationCommands = (run) =>
  run.argv
    .filter(
      (a) =>
        a[0] === "exec" &&
        a.some((x) => x.startsWith("restore-drill-rehearsal-"))
    )
    .map((a) => a.at(-1));
const PRESTART = "scripts/prestart.sh";

const REHEARSAL_PHASE = /^\| rehearsal \| \d+ \|$/mu;

test("a rehearsal accepts a restored release revision with a newer image", () => {
  const run = rehearse();
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const { rehearsal, databases, timings } = run.result;
  assert.equal(rehearsal.image, NEXT_IMAGE);
  assert.equal(databases.app_prod.revision, "h1");
  assert.deepEqual(Object.keys(timings), [
    "download",
    "start database",
    "restore",
    "verify",
    "rehearsal",
  ]);
  const configs = [
    "alembic.ini",
    ...DOMAINS.map((d) => `src/${d}/alembic.ini`),
  ];
  assert.deepEqual(
    Object.values(JSON.parse(run.passedEnv.DRILL_HISTORIES)),
    configs.map((ini) => [ini, "h1"])
  );
  assert.deepEqual(migrationCommands(run).slice(1), [...configs, PRESTART]);
  assert.deepEqual(rehearsal.histories.main, {
    start: "h1",
    head: "h3",
    pending: ["h2", "h3"],
    applied: [
      ["h2", 0.5],
      ["h3", 1.25],
    ],
    result: "passed",
  });
  assert.ok(run.stdout.includes("### Migration rehearsal"));
  assert.ok(run.stdout.includes("Production's privileges are not restored"));
  assert.ok(run.stdout.includes(NEXT_IMAGE));
  assert.ok(run.stdout.includes("| main | h1 | h3 | 2 | 1.75 | passed |"));
  assert.ok(run.stdout.includes("| main | h3 | 1.25 |"));
  assert.ok(!run.stdout.includes("| main | h2 | 0.50 |"));
  assert.ok(
    run.argv.some(
      (a) =>
        a[0] === "rm" && a.includes(valuesOf(rehearsalStart(run), "--name")[0])
    )
  );
  assert.ok(removedNetwork(run) && removedDatabase(run));
});

test("a rehearsal refuses a revision that the image does not know, before anything runs", () => {
  for (const entry of [
    { known: false, heads: ["h3"], pending: [] },
    { known: true, heads: ["h3", "h4"], pending: [] },
  ]) {
    const run = rehearse({ FAKE_PLAN: JSON.stringify(entry) });
    assert.equal(run.code, 1);
    assert.ok(run.stdout.includes(entry.known ? "h3, h4" : "does not know h1"));
    assert.ok(run.stdout.includes("transport:"));
    assert.equal(migrationCommands(run).length, 1);
  }
});

test("a rehearsal is refused when the restored copy is not at the release's revision", () => {
  const run = rehearse({ FAKE_REVISION: "h0" });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("migration drift"));
  assert.ok(run.stdout.includes("restore or migration checks failed first"));
  assert.equal(rehearsalStart(run), undefined);
});

test("a rehearsal needs all six restored histories", () => {
  const run = rehearse({}, { populate: (root) => writeDay(root, 0) });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("transport: not restored"));
  assert.equal(rehearsalStart(run), undefined);
});

test("a rehearsal is refused when the backup was not decrypted", () => {
  const run = rehearse({}, { key: false });
  assert.equal(run.code, 1);
  assert.ok(!run.result.passed && run.stdout.includes("Restore drill: FAILED"));
  assert.ok(
    run.stdout.includes(
      "the rehearsal needs --age-identity: encrypted backups cannot be restored without the private key"
    )
  );
  assert.deepEqual(run.argv, []);
});

test("an ordinary drill still demands the exact revision and starts no rehearsal", () => {
  const run = drillRun({ env: { FAKE_REVISION: "h0" } });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("migration drift"));
  assert.ok(!("rehearsal" in run.result));
  assert.ok(!run.stdout.includes("rehearsal"));
  assert.ok(!JSON.stringify(run.argv).includes("restore-drill-rehearsal-"));
});

const FAILED_MIGRATION = JSON.stringify({
  applied: [["h2", 3]],
  error: { kind: "UniqueViolation", sqlstate: "23505" },
});

test("a failing migration names the revision and the kind of error, not its words", () => {
  const run = rehearse({ FAKE_APPLY: FAILED_MIGRATION });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("main: h3 failed"));
  assert.ok(
    run.stdout.includes("UniqueViolation") && run.stdout.includes("23505")
  );
  assert.deepEqual(migrationCommands(run).slice(1), ["alembic.ini"]);
  const { histories } = run.result.rehearsal;
  assert.deepEqual(histories.main.applied, []);
  assert.deepEqual(histories.main.attempted, [["h2", 3]]);
  assert.ok(run.stdout.includes("- main: h2, 3.00 s"));
  assert.equal(histories.wxproducts.result, "not run");
  assert.ok(!run.stdout.includes("| main | h2 |"));
});

test("an error before any migration is not said to be of the first one", () => {
  const run = rehearse({
    FAKE_APPLY: JSON.stringify({
      ...JSON.parse(FAILED_MIGRATION),
      applied: [],
    }),
  });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("main: before or in h2 failed"), run.stdout);
});

test("a step that is killed is named with the likely reason", () => {
  const run = rehearse({ FAKE_KILLED: "src/wxwatch/alembic.ini" });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("wxwatch: docker exited with 137"));
  assert.ok(run.stdout.includes("probably over its 768m memory limit"));
  const { histories } = run.result.rehearsal;
  assert.equal(histories.wxproducts.result, "passed");
  assert.equal(histories.wxwatch.result, "stopped");
  assert.equal(histories.eregister.result, "not run");
});

test("a revision over the time limit fails the rehearsal and is named", () => {
  const run = rehearse(
    {},
    { flags: [...REHEARSE, "--max-revision-seconds", "1"] }
  );
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("main: h3 took 1.25s"));
  assert.equal(migrationCommands(run).at(-1), PRESTART);
});

test("a dropped table and a smaller one are listed with their counts", () => {
  const run = rehearse({
    FAKE_COUNTS: "public.staff|5\npublic.old|7",
    FAKE_AFTER_COUNTS: "public.staff|2\npublic.extra|8",
  });
  assert.equal(run.code, 0, run.stdout);
  assert.ok(run.stdout.includes("| main | public.staff | 5 | 2 |"));
  assert.ok(run.stdout.includes("| main | public.old | 7 | gone |"));
  assert.ok(!run.stdout.includes("public.extra"));
  const { tables, new_tables } = run.result.rehearsal;
  assert.deepEqual(tables.main, {
    "public.staff": [5, 2],
    "public.old": [7, "gone"],
  });
  assert.equal(new_tables.main, 1);
  assert.equal(new_tables.transport, 0);
});

test("a rehearsal compares counted rows, an ordinary drill reads the estimates", () => {
  const env = {
    FAKE_COUNTS: "public.staff|500",
    FAKE_AFTER_COUNTS: "public.staff|499",
    FAKE_ESTIMATES: "public.staff|480",
  };
  const run = rehearse(env);
  assert.equal(run.code, 0, run.stdout);
  assert.deepEqual(run.result.rehearsal.tables.main, {
    "public.staff": [500, 499],
  });
  assert.equal(run.result.databases.app_prod.rows, 500);
  assert.equal(drillRun({ env }).result.databases.app_prod.rows, 480);
});

test("the time of a rehearsal counts, also when it fails", () => {
  for (const env of [{}, { FAKE_APPLY: FAILED_MIGRATION }]) {
    const run = rehearse({ FAKE_SLOW_MIGRATION: "0.2", ...env });
    assert.ok(run.result.timings.rehearsal >= 0.2);
    assert.match(run.stdout, REHEARSAL_PHASE);
  }
});

test("the final check compares every database to the image head", () => {
  const run = rehearse({ FAKE_AFTER_HEAD: "h2" });
  assert.equal(run.code, 1);
  for (const name of ["main", ...DOMAINS]) {
    assert.ok(run.stdout.includes(`${name}: expected h3, found h2`));
  }
});

test("an image with nothing new says so for every history", () => {
  const run = rehearse({ FAKE_NO_NEW: "1" });
  assert.equal(run.code, 0, run.stdout);
  assert.ok(
    run.stdout.includes(
      "This image has no new migrations: nothing was rehearsed"
    )
  );
  assert.deepEqual(migrationCommands(run).slice(1), [PRESTART]);
  for (const name of ["main", ...DOMAINS]) {
    assert.equal(run.result.rehearsal.histories[name].result, "nothing new");
    assert.ok(
      run.stdout.includes(`| ${name} | h1 | h1 | 0 | 0.00 | nothing new |`)
    );
  }
});

test("after a failed or stopped rehearsal nothing is left", () => {
  for (const env of [
    { FAKE_APPLY: FAILED_MIGRATION },
    { FAKE_STOP_MIGRATION: "1" },
  ]) {
    const run = rehearse(env);
    assert.equal(run.code, 1);
    if (env.FAKE_STOP_MIGRATION) {
      assert.ok(run.stdout.includes("stopped by SIGTERM"));
    }
    const name = valuesOf(rehearsalStart(run), "--name")[0];
    assert.ok(run.argv.some((a) => a[0] === "rm" && a.includes(name)));
    assert.ok(removedDatabase(run) && removedNetwork(run));
    assert.deepEqual(migrationCommands(run).slice(1), ["alembic.ini"]);
  }
});

test("a failing prestart fails the rehearsal without showing its output", () => {
  const run = rehearse({ FAKE_PRESTART: "17" });
  assert.equal(run.code, 1);
  assert.ok(run.stdout.includes("prestart"));
  assert.ok(run.stdout.includes("exit 17"));
  assert.ok(run.stdout.includes("IntegrityError"));
  assert.ok(run.stdout.includes("EMAIL_HASH_PEPPER"));
});

test("malformed plans and migration results cannot quote tool output", () => {
  for (const env of [
    { FAKE_PLAN: '{"known":true,"heads":["hunter2!"],"pending":[]}' },
    {
      FAKE_APPLY: '{"applied":[],"error":{"kind":"hunter2!","sqlstate":null}}',
    },
    { FAKE_APPLY: '{"applied":[["h2",NaN],["h3",1]],"error":null}' },
    { FAKE_APPLY: '{"applied":[["h3",1]],"error":null}' },
  ]) {
    const run = rehearse(env);
    assert.equal(run.code, 1);
    assert.ok(!migrationCommands(run).includes(PRESTART));
    if (env.FAKE_PLAN) {
      assert.equal(migrationCommands(run).length, 1);
    }
  }
});

test("the image scripts plan in upgrade order and time the callbacks and commit", () => {
  python(`
import json, os, subprocess, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as folder:
    def module(name, code=""):
        path = Path(folder, name + ".py")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(code)

    def execute(script, *args, **settings):
        result = subprocess.run(["python3", "-c", script, *args], cwd=folder,
            env={**os.environ, "PYTHONPATH": folder, **settings},
            check=True, capture_output=True, text=True)
        assert "hunter2" not in result.stdout + result.stderr
        return json.loads(result.stdout.splitlines()[-1])

    for name in ("alembic", "alembic/runtime", "sqlalchemy"):
        module(name + "/__init__")
    module("alembic/config", """
class Config:
    def __init__(self, ini):
        self.ini = ini
""")
    module("alembic/util", "class CommandError(Exception): pass")
    module("alembic/script", """
from types import SimpleNamespace
from alembic.util import CommandError
class ScriptDirectory:
    @classmethod
    def from_config(cls, config):
        assert config.ini == "test.ini"
        return cls()
    def get_heads(self):
        return ["merge"]
    def get_revision(self, name):
        if name == "unknown":
            raise CommandError("hunter2")
        return SimpleNamespace(revision="start")
    def iterate_revisions(self, head, start, *, implicit_base=False):
        assert (head, start, implicit_base) == ("merge", "start", True)
        return (SimpleNamespace(revision=r) for r in ("merge", "side", "next"))
""")
    plan = execute(drill.REHEARSAL_PLAN_SCRIPT, DRILL_HISTORIES=json.dumps({
        "main": ["test.ini", "start"], "other": ["test.ini", "unknown"],
        "partial": ["test.ini", "star"]}))
    assert plan["main"] == dict(known=True, heads=["merge"], pending=["next","side","merge"])
    assert not plan["other"]["known"] and not plan["partial"]["known"]

    module("sqlalchemy/exc", """
class DBAPIError(Exception):
    def __init__(self, orig):
        self.orig = orig
""")
    module("alembic/runtime/environment", """
class EnvironmentContext:
    def configure(self, *, connection, on_version_apply):
        assert connection == "db"
        self.callbacks = on_version_apply
""")
    module("alembic/command", """
import os, time
from types import SimpleNamespace
from sqlalchemy.exc import DBAPIError
from alembic.runtime.environment import EnvironmentContext
class UniqueViolation(Exception):
    sqlstate = "23505"
def upgrade(config, destination):
    assert (config.ini, destination) == ("test.ini", "head")
    print("an earlier line")
    clock = 13
    time.monotonic = lambda: clock
    seen = []
    def existing(**kw):
        seen.append(kw["step"].up_revision_id)
    ctx = EnvironmentContext()
    ctx.configure(connection="db", on_version_apply=existing)
    for rev, duration in (("next", 2), ("side", 3), ("merge", 4)):
        clock += duration
        if rev == "side" and os.environ["FAIL"] == "1":
            raise DBAPIError(UniqueViolation("hunter2"))
        for callback in ctx.callbacks:
            callback(step=SimpleNamespace(up_revision_id=rev), ctx=ctx, heads=set(), run_args={})
    assert seen == ["next", "side", "merge"]
    clock += 5
""")
    ok = execute(drill.REHEARSAL_RUN_SCRIPT, "test.ini", FAIL="0")
    assert ok == dict(applied=[["next", 2], ["side", 3], ["merge", 9]], error=None), ok
    failed = execute(drill.REHEARSAL_RUN_SCRIPT, "test.ini", FAIL="1")
    assert failed == dict(applied=[["next", 2]],
        error=dict(kind="UniqueViolation", sqlstate="23505")), failed
`);
});
