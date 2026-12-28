import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AGE_STUB } from "./age-stub.mjs";

// Runs a Python snippet against the drill module's pure functions.
function python(body) {
  execFileSync("python3", [
    "-c",
    `
import datetime
import importlib.util
spec = importlib.util.spec_from_file_location("drill", "scripts/production/restore-drill.py")
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)
now = datetime.datetime.now(datetime.timezone.utc)
def raises(call):
    try:
        call()
    except ValueError:
        return True
    return False
${body}
`,
  ]);
}

test("manifest accepts a fresh complete marker and rejects unsafe ones", () => {
  python(`
hour = datetime.timedelta(hours=1)
def batch(t, suffix="aaaaaaaa"): return t.strftime("%Y%m%dT%H%M%SZ") + "-" + suffix
def rows(t, end=".dump.age", root="production/core/"):
    return [{"database": d, "key": f"{root}{batch(t)}/{d}{end}"} for d in ("app_prod", "wxwatch")]
def marker(t, **changes):
    return {"environment": "production", "completed_at": t.isoformat(), "databases": rows(t)} | changes
good = marker(now)
assert drill.read_manifest(good, "production", now) == [
    (row["database"], row["key"]) for row in good["databases"]]
def with_key(key, name="app_prod"): return marker(now, databases=[{"database": name, "key": key}])
folder = f"production/core/{batch(now)}"
other = f"production/core/{batch(now, 'bbbbbbbb')}"
bad = {
    "another environment": marker(now, environment="staging"),
    "too old": marker(now - 25 * hour),
    "in the future": marker(now + hour),
    "no timezone": marker(now, completed_at=now.replace(tzinfo=None).isoformat()),
    "no database": marker(now, databases=[]),
    "twice": marker(now, databases=[good["databases"][0]] * 2),
    "traversal": with_key("production/core/../../etc/passwd"),
    "other environment's dump": with_key(f"staging/core/{batch(now)}/app_prod.dump.age"),
    "leading slash": with_key(f"/{folder}/app_prod.dump.age"),
    "bad database name": with_key(f"{folder}/x.dump.age", "app prod; drop"),
    "similar folder": with_key(f"production/corex/{batch(now)}/app_prod.dump.age"),
    "no batch folder": with_key("production/core/app_prod.dump.age"),
    "batch in another form": with_key("production/core/b1/app_prod.dump.age"),
    "batch with another ending": with_key(f"production/core/{batch(now, 'x')}/app_prod.dump.age"),
    "another database's file": with_key(f"{folder}/wxwatch.dump.age"),
    "extra folder": with_key(f"{folder}/x/app_prod.dump.age"),
    "other file type": with_key(f"{folder}/app_prod.sql.age"),
    "line break": with_key(f"{folder}/app_prod.dump.age\\n"),
    "two sets": marker(now, databases=[good["databases"][0],
        {"database": "wxwatch", "key": f"{other}/wxwatch.dump.age"}]),
    "finished before it started": marker(now, completed_at=(now - hour).isoformat()),
    "time of another set": marker(now, databases=rows(now - datetime.timedelta(days=19))),
    "not encrypted": marker(now, databases=rows(now, ".dump")),
}
for label, value in bad.items():
    assert raises(lambda: drill.read_manifest(value, "production", now)), label
# A set takes minutes to write, so its marker is a little newer than its folder name.
slow = marker(now - hour, completed_at=now.isoformat())
assert drill.read_manifest(slow, "production", now)
# Only age makes a valid marker give way, also one from before encryption.
for end in (".dump.age", ".dump"):
    then = now - datetime.timedelta(days=19)
    try:
        drill.read_manifest(marker(then, databases=rows(then, end)), "production", now)
    except drill.NoCompleteSet:
        continue
    raise AssertionError(end)
`);
});

test("version table detection finds one table, none, or refuses several", () => {
  python(`
assert drill.version_table_of(["alembic_version"]) == "alembic_version"
assert drill.version_table_of(["events_alembic_version"]) == "events_alembic_version"
assert drill.version_table_of([]) is None
assert drill.version_table_of(["payload_migrations"]) is None
assert raises(lambda: drill.version_table_of(["alembic_version", "x_alembic_version"]))
`);
});

test("database checks report drift, empty restores, missing heads and floors", () => {
  python(`
heads = {"alembic_version": "h1"}
ok = lambda **k: drill.check_database(**({"name": "app_prod", "version_table": "alembic_version",
    "revision": "h1", "counts": {"public.staff": 5}, "heads": heads, "floors": {},
    "non_alembic": ["cms"]} | k))
assert ok() == []
assert "drift" in ok(revision="h0")[0]
assert "no tables" in ok(counts={})[0]
assert "empty" in ok(counts={"public.staff": 0})[0]
assert "no code head" in ok(version_table="other_alembic_version")[0]
assert "no Alembic version table" in ok(version_table=None)[0]
assert ok(name="gms_cms", version_table=None) == []
below = ok(floors={"app_prod": {"public.staff": 10}})
assert len(below) == 1 and "below the floor of 10" in below[0]
assert ok(floors={"app_prod": {"public.staff": 5}}) == []
assert ok(floors={"other_db": {"public.staff": 99}}) == []
`);
});

test("summary fails on problems or slow recovery and never lists row contents", () => {
  python(`
results = {"app_prod": {"tables": 2, "rows": 9, "revision": "h1", "counts": {"public.staff": 9}}}
text, passed = drill.render_summary("production", results, {"restore": 10.0}, 7200, [])
assert passed and "PASSED" in text and "app_prod" in text
text, passed = drill.render_summary("production", results, {"restore": 10.0}, 7200, ["x: broke"])
assert not passed and "FAILED" in text and "x: broke" in text
text, passed = drill.render_summary("production", results, {"restore": 8000.0}, 7200, [])
assert not passed and "exceeded 7200s" in text
assert "Not yet verified: starting the API" in text
`);
});

test("error descriptions never include command arguments", () => {
  python(`
import subprocess
error = subprocess.CalledProcessError(1, ["docker", "run", "-e", "SECRET=hunter2"])
assert drill.describe(error) == "docker exited with 1"
assert "hunter2" not in drill.describe(error)
`);
});

test("daily layout picks the newest dump per database and rejects gaps and old dumps", () => {
  python(`
fmt = lambda t: t.strftime("%Y%m%d_%H%M%S")
day = lambda t: t.strftime("%Y/%m/%d")
def key(name, t): return f"production/{day(t)}/{name}_{fmt(t)}.dump"
older = now - datetime.timedelta(hours=20)
newer = now - datetime.timedelta(hours=2)
keys = [key("app_prod", older), key("app_prod", newer), key("wxwatch", newer), key("gms_cms", newer),
        "production/2026/01/01/notes.txt", "staging/2026/01/01/app_prod_20260101_000000.dump",
        "production/core/latest-success.json"]
picked = drill.discover_daily(keys, now, ("app_prod", "wxwatch"))
assert picked == [("app_prod", key("app_prod", newer)), ("gms_cms", key("gms_cms", newer)),
                  ("wxwatch", key("wxwatch", newer))], picked
assert raises(lambda: drill.discover_daily(keys, now, ("app_prod", "events")))
stale = [key("app_prod", now - datetime.timedelta(hours=30)), key("wxwatch", newer)]
assert raises(lambda: drill.discover_daily(stale, now, ("app_prod", "wxwatch")))
traversal = ["production/../x/2026/01/app_prod_20260101_000000.dump"]
assert raises(lambda: drill.discover_daily(traversal, now, ("app_prod",)))
`);
});

test("oldest daily pick: none, one, incomplete days skipped, ties repeatable", () => {
  python(`
fmt = lambda t: t.strftime("%Y%m%d_%H%M%S")
day = lambda t: t.strftime("%Y/%m/%d")
def key(name, t): return f"production/{day(t)}/{name}_{fmt(t)}.dump"
need = ("app_prod", "wxwatch")
# No backups at all, and only unrelated keys, both refuse.
assert raises(lambda: drill.discover_daily_oldest([], need))
assert raises(lambda: drill.discover_daily_oldest(
    ["production/core/latest-success.json", "production/objects/x/success.json"], need))
# One complete set: it is both the newest and the oldest.
one = now - datetime.timedelta(days=3)
taken, picked, skipped = drill.discover_daily_oldest([key("app_prod", one), key("wxwatch", one)], need)
assert taken == one.replace(microsecond=0) and skipped == 0
assert picked == [("app_prod", key("app_prod", one)), ("wxwatch", key("wxwatch", one))], picked
# The oldest day lacks wxwatch (incomplete): it is skipped and counted, and the next
# day wins over a newer complete one. Extra databases in the set are restored too.
d30, d29, d1 = (now - datetime.timedelta(days=n) for n in (30, 29, 1))
keys = [key("app_prod", d30),
        key("app_prod", d29), key("wxwatch", d29), key("gms_cms", d29),
        key("app_prod", d1), key("wxwatch", d1),
        "production/notaday/x/app_prod_20260101_000000.dump",
        "staging/2026/01/01/app_prod_20260101_000000.dump"]
taken, picked, skipped = drill.discover_daily_oldest(keys, need)
assert skipped == 1 and taken == d29.replace(microsecond=0), (taken, skipped)
assert [n for n, _ in picked] == ["app_prod", "gms_cms", "wxwatch"]
assert all(day(d29) in k for _, k in picked), picked
# Two runs on one day: the earliest dump of each database is taken, and equal
# timestamps resolve the same way every time whatever the listing order.
early = d29.replace(hour=2, minute=0, second=0, microsecond=0)
late = early + datetime.timedelta(hours=6)
same = [key("app_prod", late), key("wxwatch", early), key("app_prod", early), key("wxwatch", late)]
for order in (same, list(reversed(same))):
    taken, picked, _ = drill.discover_daily_oldest(order, need)
    assert taken == early and picked == [("app_prod", key("app_prod", early)), ("wxwatch", key("wxwatch", early))], picked
# Only incomplete days: refuse rather than restore a partial set.
assert raises(lambda: drill.discover_daily_oldest([key("app_prod", d30), key("app_prod", d1)], need))
`);
});

test("oldest core pick: none, one, incomplete sets skipped, ties repeatable, tampering refused", () => {
  python(`
P = "staging/core/"
def batch(t, suffix="aaaaaaaa"): return t.strftime("%Y%m%dT%H%M%SZ") + "-" + suffix
def marker(b, t, absent=(), dbs=("app_prod", "wxwatch"), env="staging"):
    return {"environment": env, "completed_at": t.isoformat(), "absent_before_provisioning": list(absent),
            "databases": [{"database": d, "key": f"{P}{b}/{d}.dump"} for d in dbs]}
def bucket(*sets):
    keys, markers = [P + "latest-success.json"], {}
    for b, m, dumps in sets:
        keys += [f"{P}{b}/{d}.dump" for d in dumps]
        if m is not None:
            keys.append(f"{P}{b}/success.json")
            markers[f"{P}{b}/success.json"] = m
    return keys, markers.__getitem__
both = ("app_prod", "wxwatch")
# No backups: refuse.
keys, load = bucket()
assert raises(lambda: drill.select_core_oldest(keys, "staging", load))
# One complete set.
t1 = now - datetime.timedelta(days=5)
b1 = batch(t1)
keys, load = bucket((b1, marker(b1, t1), both))
taken, entries, skipped = drill.select_core_oldest(keys, "staging", load)
assert taken == t1 and skipped == 0
assert entries == [("app_prod", f"{P}{b1}/app_prod.dump"), ("wxwatch", f"{P}{b1}/wxwatch.dump")]
# Older sets that are incomplete are skipped and counted: no success.json (an
# interrupted run), a bootstrap set missing the CMS, and a set whose dump expired.
t = [now - datetime.timedelta(days=n) for n in (29, 28, 27, 26, 2)]
b = [batch(x) for x in t]
keys, load = bucket(
    (b[0], None, both),
    (b[1], marker(b[1], t[1], absent=["gms_cms"]), both),
    (b[2], marker(b[2], t[2]), ("app_prod",)),
    (b[3], marker(b[3], t[3]), both),
    (b[4], marker(b[4], t[4]), both))
taken, entries, skipped = drill.select_core_oldest(keys, "staging", load)
assert taken == t[3] and skipped == 3, (taken, skipped)
assert all(b[3] in k for _, k in entries)
# Two sets in the same second: the batch suffix decides, whatever the listing order.
tt = now - datetime.timedelta(days=10)
first, second = batch(tt, "0000000a"), batch(tt, "0000000b")
keys, load = bucket((second, marker(second, tt), both), (first, marker(first, tt), both))
for order in (keys, list(reversed(keys))):
    assert all(first in k for _, k in drill.select_core_oldest(order, "staging", load)[1])
# Only incomplete sets: refuse.
keys, load = bucket((b[0], None, both), (b[1], marker(b[1], t[1], absent=["gms_cms"]), both))
assert raises(lambda: drill.select_core_oldest(keys, "staging", load))
# A marker for another environment, or pointing outside its batch, is refused, not skipped.
keys, load = bucket((b1, marker(b1, t1, env="production"), both))
assert raises(lambda: drill.select_core_oldest(keys, "staging", load))
bad = marker(b1, t1)
bad["databases"][0]["key"] = f"{P}{b[4]}/app_prod.dump"
keys, load = bucket((b1, bad, both), (b[4], marker(b[4], t[4]), both))
assert raises(lambda: drill.select_core_oldest(keys, "staging", load))
keys, load = bucket((b1, marker(b[4], t[4]), both), (b[4], marker(b[4], t[4]), both))
assert raises(lambda: drill.select_core_oldest(keys, "staging", load))
`);
});

test("an older migration revision passes only when the oldest copy is picked", () => {
  python(`
args = {"name": "app_prod", "version_table": "alembic_version", "revision": "h0",
        "counts": {"public.staff": 5}, "heads": {"alembic_version": "h1"}, "floors": {},
        "non_alembic": ["cms"]}
assert "drift" in drill.check_database(**args)[0]
assert drill.check_database(**args, require_head=False) == []
assert "records no revision" in drill.check_database(**(args | {"revision": None}), require_head=False)[0]
assert "no Alembic version table" in drill.check_database(**(args | {"version_table": None}), require_head=False)[0]
`);
});

// A fake `docker` on PATH lets the real drill script run end to end. It records every
// command line (and the value of every `-e NAME` pass-through) and answers from env.
const FAKE_DOCKER = `#!/usr/bin/env python3
import json, os, sys, time
args = sys.argv[1:]
log = os.environ["FAKE_LOG"]
def record(kind, value):
    with open(log, "a") as out:
        out.write(json.dumps([kind, value]) + "\\n")
record("argv", args)
for i, a in enumerate(args):
    if a == "-e" and i + 1 < len(args) and "=" not in args[i + 1]:
        record("env", {args[i + 1]: os.environ.get(args[i + 1], "")})
head = args[0]
joined = " ".join(args)
def signal_drill():
    if os.environ.get("FAKE_SIGNAL"):
        os.kill(os.getppid(), int(os.environ["FAKE_SIGNAL"]))
def flood(command, out):
    if os.environ.get("FAKE_FLOOD") == command:
        for _ in range(64):
            out.write("hunter2\\n" * (1 << 17))
if head == "rm" or args[:2] == ["network", "rm"]:
    signal_drill()
    if os.environ.get("FAKE_REMOVAL") == "hangs":
        time.sleep(10)
    sys.exit(1 if os.environ.get("FAKE_REMOVAL") else 0)
elif head == "ps" or args[:2] == ["network", "ls"]:
    # What is still there: nothing, or with FAKE_REMOVAL everything ("stuck") or
    # everything until it was removed twice ("late").
    name = args[-1].removeprefix("name=")
    asked = sum(chr(34) + "rm" + chr(34) in line and name in line for line in open(log))
    late = os.environ.get("FAKE_REMOVAL") == "late" and asked < 2
    if late or os.environ.get("FAKE_REMOVAL") == "stuck":
        print("0123456789ab")
    sys.exit(1 if os.environ.get("FAKE_REMOVAL") == "unknown" else 0)
elif head == "image" and ".Config.Cmd" in joined:
    print(os.environ.get("FAKE_IMAGE_COMMAND", '[null, ["uvicorn", "src.main:app"]]'))
elif head == "image" and "inspect" in args:
    print(os.environ.get("FAKE_IMAGE_VOLUMES", '{"/var/lib/postgresql/data":{}}'))
elif head == "inspect" and ".ExitCode" in joined:
    print(os.environ.get("FAKE_ENDED", "1 false"))
elif head == "logs":
    # The API writes to both outputs: here the last line goes to the second one.
    lines = os.environ.get("FAKE_API_LOG", "").splitlines()
    print("\\n".join(lines[:-1]))
    print("\\n".join(lines[-1:]), file=sys.stderr)
elif head == "exec" and "createdb" in args:
    if os.environ.get("FAKE_CREATEDB_ERROR"):
        print(os.environ["FAKE_CREATEDB_ERROR"], file=sys.stderr)
        sys.exit(1)
elif head == "inspect" and ".Mounts" in joined:
    print(os.environ.get("FAKE_MOUNTS", "[]"))
elif head == "run" and any(a.startswith("/var/lib/postgresql") for a in args):
    print("pgid")
elif head == "run":
    if os.environ.get("FAKE_RUN_FAILS"):
        print("docker: boom " + os.environ["FAKE_RUN_FAILS"], file=sys.stderr)
        sys.exit(125)
    print("apiid")
elif head == "exec" and "pg_isready" in args:
    # The image's setup server answers on the socket at once, the real one a little later.
    asked = open(log).read().count("127.0.0.1")
    if "127.0.0.1" in args and asked < 2:
        sys.exit(2)
elif head == "exec" and "pg_restore" in args and "--list" in args:
    print("; Archive created at 2026-12-27 01:00:00 UTC")
    print(os.environ.get("FAKE_DATABASE_LINE", "9; 1262 5 DATABASE - some_db live_login"))
    print("8; 1259 7 TABLE public staff live_login")
    print(os.environ.get("FAKE_OWNERS", ""))
elif head == "exec" and "pg_restore" in args:
    sys.stdin.buffer.read()
    signal_drill()
    flood("pg_restore", sys.stderr)
    if os.environ.get("FAKE_RESTORE_ERROR"):
        print(os.environ["FAKE_RESTORE_ERROR"], file=sys.stderr)
        sys.exit(1)
    time.sleep(float(os.environ.get("FAKE_SLOW_RESTORE", "0")))
elif head == "exec" and "psql" in args:
    sql = args[-1]
    db = args[args.index("-d") + 1]
    domain = os.environ.get("FAKE_HISTORIES") and db != "app_prod"
    after = "scripts/prestart.sh" in open(log).read()
    if "is_superuser" in sql:
        if os.environ.get("FAKE_SUPERUSER", "yes") == "yes":
            print("11111111-2222-3333-4444-555555555555")
    elif "information_schema.tables" in sql:
        print((db + "_" if domain else "") + "alembic_version")
    elif "pg_stat_user_tables" in sql or "count(*)" in sql:
        flood("psql", sys.stdout)
        counts = os.environ.get("FAKE_COUNTS", "public.staff|5")
        if "count(*)" not in sql:
            counts = os.environ.get("FAKE_ESTIMATES", counts)
        if after and not domain:
            counts = os.environ.get("FAKE_AFTER_COUNTS", counts)
        print(counts)
    elif "version_num" in sql:
        if after and not os.environ.get("FAKE_NO_NEW"):
            print(os.environ.get("FAKE_AFTER_HEAD", "h3"))
        else:
            print(os.environ.get("FAKE_REVISION", "h1"))
elif head == "exec" and "DRILL_HISTORIES" in args:
    histories = json.loads(os.environ["DRILL_HISTORIES"])
    plan = {}
    for name, (ini, start) in histories.items():
        pending = [] if os.environ.get("FAKE_NO_NEW") else ["h2", "h3"]
        plan[name] = dict(known=True, heads=[pending[-1] if pending else start], pending=pending)
    if "FAKE_PLAN" in os.environ:
        plan["transport"] = json.loads(os.environ["FAKE_PLAN"])
    print(json.dumps(plan))
elif head == "exec" and args[-1].endswith(".ini"):
    print("hunter2", file=sys.stderr)
    print("private migration output hunter2")
    time.sleep(float(os.environ.get("FAKE_SLOW_MIGRATION", "0")))
    if os.environ.get("FAKE_STOP_MIGRATION"):
        os.kill(os.getppid(), 15)
    sys.exit(137) if args[-1] == os.environ.get("FAKE_KILLED") else None
    print(os.environ.get("FAKE_APPLY", '{"applied":[["h2",0.5],["h3",1.25]],"error":null}'))
elif head == "exec" and args[-2:] == ["bash", "scripts/prestart.sh"]:
    print("hunter2 EMAIL_HASH_PEPPER")
    print("IntegrityError: hunter2 HUNTER2_SECRET Hunter2Error", file=sys.stderr)
    sys.exit(int(os.environ.get("FAKE_PRESTART", "0")))
elif head == "inspect":
    # FAKE_EXITED: never up. FAKE_STOPS_AT: down once a command had this in it.
    stops_at = os.environ.get("FAKE_STOPS_AT")
    stopped = stops_at and stops_at in open(log).read()
    print("false" if stopped or os.environ.get("FAKE_EXITED") else "true")
elif head == "exec" and "curl" in args:
    if os.environ.get("FAKE_HEALTH", "ok") == "ok":
        print("true")
    else:
        sys.exit(7)
elif head == "exec" and "DRILL_USER_ID" in args:
    if os.environ.get("FAKE_TOKEN_KILLED"):
        sys.exit(137)
    print("fake.jwt.value")
elif head == "exec" and "DRILL_TOKEN" in args:
    bad = os.environ.get("FAKE_BAD_PATH")
    for path in json.loads(os.environ["DRILL_PATHS"]):
        status = 500 if bad and path.startswith(bad) else 200
        print(json.dumps({"path": path, "status": status}))
`;

// A fake `aws` on PATH serves the same folder as a bucket, so the real command lines
// run. FAKE_SIZES maps part of a key to the size the bucket reports for it, FAKE_CHANGED
// names an object that is uploaded again just before it is downloaded, and FAKE_WAIT a
// command that hangs.
const FAKE_AWS = `#!/usr/bin/env python3
import json, os, shutil, sys, time
from pathlib import Path
args = sys.argv[1:]
root = Path(os.environ["FAKE_BUCKET"])
with open(os.environ["FAKE_AWS_LOG"], "a") as out:
    out.write(json.dumps(args) + "\\n")
def option(name):
    return args[args.index(name) + 1] if name in args else None
if args[1] == os.environ.get("FAKE_WAIT"):
    time.sleep(10)
if args[:2] == ["s3api", "list-objects-v2"]:
    keys = sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())
    keys = [k for k in keys if k.startswith(option("--prefix"))]
    if option("--delimiter"):
        rest = len(option("--prefix"))
        keys = sorted({k[:rest] + k[rest:].split("/")[0] + "/" for k in keys if "/" in k[rest:]})
    print(json.dumps(keys or None))
elif args[:2] == ["s3api", "head-object"]:
    path = root / option("--key")
    if not path.is_file():
        sys.exit(254)
    if option("--query") == "LastModified":
        # AWS CLI 2 prints the ISO form, version 1 the HTTP form.
        style = os.environ.get("FAKE_DATES", "%Y-%m-%dT%H:%M:%S+00:00")
        print(time.strftime(style, time.gmtime(path.stat().st_mtime)))
        sys.exit(0)
    sizes = json.loads(os.environ.get("FAKE_SIZES", "{}"))
    print(next((v for k, v in sizes.items() if k in option("--key")), path.stat().st_size))
elif args[:2] == ["s3", "cp"]:
    source = root / args[2].removeprefix("s3://drill-bucket/")
    if os.environ.get("FAKE_CHANGED", "/") in source.name:
        os.utime(source)
    shutil.copyfile(source, args[3])
else:
    sys.exit(2)
`;

const HEADS = {
  alembic_version: "h1",
  eregister_alembic_version: "h1",
  wxwatch_alembic_version: "h1",
};
const DATABASES = ["app_prod", "eregister", "wxwatch"];

const DAY_MS = 24 * 60 * 60 * 1000;
// What the age stand-in accepts and turns back into "x".
const SEALED = "age-encryption.org/v1\n-> X25519 stub\nx";
// An object in the fake bucket; its file time is the bucket's upload time.
function upload(path, content, uploaded) {
  writeFileSync(path, content);
  utimesSync(path, uploaded, uploaded);
}

// One scheduled backup day in the fake bucket, `daysAgo` days back.
function writeDay(
  root,
  daysAgo,
  databases = DATABASES,
  { suffix = ".age", content = SEALED, uploaded } = {}
) {
  const when = new Date(Date.now() - daysAgo * DAY_MS);
  const day = when.toISOString().slice(0, 10).replaceAll("-", "/");
  const stamp = when
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace("T", "_")
    .slice(0, 15);
  const folder = join(root, "production", day);
  mkdirSync(folder, { recursive: true });
  for (const name of databases) {
    const file = join(folder, `${name}_${stamp}.dump${suffix}`);
    upload(file, content, uploaded ?? when);
  }
}

// One backup-core.py set in the fake bucket, with the latest-success marker the drill
// reads. `change` returns an altered marker (or a string, written as it is).
function writeCore(
  root,
  daysAgo,
  {
    environment = "production",
    change = (marker) => marker,
    suffix = ".age",
    uploaded,
  } = {}
) {
  const core = join(root, environment, "core");
  const when = new Date(Date.now() - daysAgo * DAY_MS);
  const name = `${when.toISOString().replace(/[-:]/gu, "").slice(0, 15)}Z-aaaaaaaa`;
  mkdirSync(join(core, name), { recursive: true });
  for (const database of DATABASES) {
    const file = join(core, name, `${database}.dump${suffix}`);
    upload(file, SEALED, uploaded ?? when);
  }
  const marker = change({
    environment,
    completed_at: when.toISOString(),
    databases: DATABASES.map((database) => ({
      database,
      key: `${environment}/core/${name}/${database}.dump${suffix}`,
    })),
    absent_before_provisioning: [],
  });
  const text = typeof marker === "string" ? marker : JSON.stringify(marker);
  writeFileSync(join(core, name, "success.json"), text);
  writeFileSync(join(core, "latest-success.json"), text);
}

const WITH_LIMITS = `
import builtins, importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location("drill", "scripts/production/restore-drill.py")
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)
vars(drill).update(json.loads(sys.argv[1]))
drill.tempfile.tempdir = os.path.dirname(os.environ["FAKE_LOG"])
stop = os.environ.get("FAKE_STOP_DURING_CLEANUP")
if stop == "entry":
    clean_up = drill.clean_up
    def signal_before_cleanup(*args):
        drill.signal.raise_signal(drill.signal.SIGTERM)
        return clean_up(*args)
    drill.clean_up = signal_before_cleanup
elif stop == "alarm":
    alarm = drill.signal.alarm
    armed = 0
    def signal_when_disarming(seconds):
        global armed
        if seconds:
            armed += 1
        elif armed == 2:
            armed += 1
            drill.signal.raise_signal(drill.signal.SIGALRM)
        return alarm(seconds)
    drill.signal.alarm = signal_when_disarming
elif stop == "handoff":
    # Deliver the signal as the drill calls out to begin cleanup, before
    # the old context manager can resume past its yield.
    def signal_at_handoff(frame, event, _):
        if (
            event == "call"
            and frame.f_code.co_name in ("__exit__", "clean_up")
            and frame.f_back is not None
            and frame.f_back.f_code is drill.drill.__code__
        ):
            sys.setprofile(None)
            drill.signal.raise_signal(drill.signal.SIGTERM)
    sys.setprofile(signal_at_handoff)
swallowed = os.environ.get("FAKE_SWALLOWED_STOP")
if swallowed:
    run_api_check = drill.run_api_check
    def stop_during_api_check(*args):
        result = run_api_check(*args)
        try:
            drill.signal.raise_signal(drill.signal.SIGTERM)
        except RuntimeError:
            pass  # Model a helper swallowing the first interruption.
        if swallowed == "alarm":
            drill.signal.raise_signal(drill.signal.SIGALRM)
        return result
    drill.run_api_check = stop_during_api_check
cleanup_error = os.environ.get("FAKE_CLEANUP_ERRORS")
if cleanup_error:
    clean_up = drill.clean_up
    def cleanup_with_errors(work, postgres, api):
        (work / "leftover.dump").write_text("fixture dump")
        def fail_alarm(_):
            raise OSError("fixture alarm disarm failed")
        def fail_api_stop():
            if cleanup_error == "timeout":
                raise drill.subprocess.TimeoutExpired(
                    ["docker", "fixture command argument"], 1, stderr="fixture command output"
                )
            if cleanup_error != "1":
                raise getattr(builtins, cleanup_error)("fixture cleanup error")
            raise drill.subprocess.CalledProcessError(
                17, ["docker", "fixture command argument"], stderr="fixture command output"
            )
        drill.signal.alarm = fail_alarm
        api.stop = fail_api_stop
        try:
            return clean_up(work, postgres, api)
        finally:
            assert not work.exists(), "cleanup left the decrypted dumps behind"
    drill.clean_up = cleanup_with_errors
if os.environ.get("FAKE_CHECK_ALARM_HANDOFF") == "1":
    alarms = []
    drill.signal.alarm = alarms.append
    run = drill.run
    def run_with_alarm_check(args, **options):
        expected = None
        if args[0] in ("aws", "age"):
            expected = [drill.DOWNLOAD_SECONDS]
        elif args[:2] == ["docker", "run"] or (args[0] == "docker" and "pg_restore" in args):
            expected = [drill.DOWNLOAD_SECONDS, 0, drill.RESTORE_SECONDS]
        if expected is not None and alarms != expected:
            raise RuntimeError(f"{args[0]} {args[1]} started with alarm calls {alarms}, expected {expected}")
        return run(args, **options)
    drill.run = run_with_alarm_check
if os.environ.get("FAKE_RESTORE_STDOUT_FAILURE") == "1":
    class ClosedOutput:
        def write(self, text):
            raise BrokenPipeError("fixture closed stdout")
        def flush(self):
            pass
    sys.stdout = ClosedOutput()
sys.exit(drill.main(sys.argv[2:]))
`;

// Runs restore-drill.py against a fake bucket and fake docker; returns what it left.
// `key: false` runs it as the scheduled job does, without the private key. `aws: true`
// reads the bucket through the fake `aws` instead of --source-dir. `limits` replaces
// constants of the script.
function drillRun({
  flags = [],
  env = {},
  heads = HEADS,
  environment = "production",
  populate = (root) => writeDay(root, 0),
  key = true,
  aws = false,
  limits = null,
} = {}) {
  const work = mkdtempSync(join(tmpdir(), "drill-test-"));
  try {
    const bin = join(work, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), FAKE_DOCKER);
    chmodSync(join(bin, "docker"), 0o755);
    writeFileSync(join(bin, "age"), AGE_STUB, { mode: 0o755 });
    writeFileSync(join(bin, "aws"), FAKE_AWS, { mode: 0o755 });
    const identity = join(work, "identity.txt");
    writeFileSync(identity, "stub identity\n");
    const awsLog = join(work, "aws.log");
    writeFileSync(awsLog, "");
    mkdirSync(join(work, "bucket"));
    populate(join(work, "bucket"));
    writeFileSync(join(work, "heads.json"), JSON.stringify(heads));
    const result = join(work, "result.json");
    const summary = join(work, "summary.md");
    const log = join(work, "docker.log");
    writeFileSync(log, "");
    const run = spawnSync(
      "python3",
      [
        ...(limits
          ? ["-c", WITH_LIMITS, JSON.stringify(limits)]
          : ["scripts/production/restore-drill.py"]),
        environment,
        "--heads",
        join(work, "heads.json"),
        ...(aws ? [] : ["--source-dir", join(work, "bucket")]),
        ...(key ? ["--age-identity", identity] : []),
        "--required",
        DATABASES.join(","),
        "--result-file",
        result,
        ...flags,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          TMPDIR: work,
          FAKE_LOG: log,
          FAKE_BUCKET: join(work, "bucket"),
          FAKE_AWS_LOG: awsLog,
          DO_SPACES_BUCKET: "drill-bucket",
          DO_SPACES_ENDPOINT: "https://example.invalid",
          AWS_ACCESS_KEY_ID: "x",
          GITHUB_STEP_SUMMARY: summary,
          ...env,
        },
      }
    );
    const lines = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    // Refused arguments (exit 2) end before there is anything to report.
    if (run.status !== 2 && !existsSync(result)) {
      fail(
        `missing restore report (exit ${run.status})\n${run.stdout}${run.stderr}`
      );
    }
    return {
      code: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      result: existsSync(result)
        ? JSON.parse(readFileSync(result, "utf8"))
        : null,
      summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
      argv: lines.filter(([kind]) => kind === "argv").map(([, v]) => v),
      aws: readFileSync(awsLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
      passedEnv: Object.assign(
        {},
        ...lines.filter(([kind]) => kind === "env").map(([, v]) => v)
      ),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const API = ["--api-check", "--api-image", "ghcr.io/x/y:production-sha-1"];
const apiRunCommand = (run) =>
  run.argv.find(
    (a) => a[0] === "run" && a.includes("ghcr.io/x/y:production-sha-1")
  );
const removedApi = (run) =>
  run.argv.some(
    (a) => a[0] === "rm" && a.some((x) => x.startsWith("restore-drill-api-"))
  );
const removedNetwork = (run) =>
  run.argv.some(
    (a) =>
      a[0] === "network" &&
      a[1] === "rm" &&
      a[2].startsWith("restore-drill-net-")
  );
const DATABASE_NAME = /^restore-drill-[0-9a-f]{8}$/u;
const removedDatabase = (run) =>
  run.argv.some((a) => a[0] === "rm" && a.some((x) => DATABASE_NAME.test(x)));
const fail = (message) => {
  throw new Error(message);
};

for (const [name, env, error] of [
  ["step summary", { GITHUB_STEP_SUMMARY: "." }, "IsADirectoryError"],
  ["stdout", { FAKE_RESTORE_STDOUT_FAILURE: "1" }, "BrokenPipeError"],
]) {
  test(`structured restore result survives a failing ${name}`, () => {
    const run = drillRun({
      environment: "staging",
      env,
      limits: {},
      populate: (root) => writeCore(root, 0, { environment: "staging" }),
    });
    if (run.code !== 1 || !run.stderr.includes(error)) {
      fail(run.stdout + run.stderr);
    }
    if (!(run.result.passed && removedDatabase(run))) {
      fail("the completed restore and cleanup were not recorded");
    }
    const survivingSummary = name === "stdout" ? run.summary : run.stdout;
    if (!survivingSummary.includes("Backup picked: newest")) {
      fail("the available summary output was not written");
    }
  });
}

test("the default pick is still the newest backup", () => {
  const run = drillRun();
  if (run.code !== 0 || run.result.backup.pick !== "newest") {
    fail(run.stdout + run.stderr);
  }
  if (!run.stdout.includes("Backup picked: newest")) {
    fail("summary does not say which backup was restored");
  }
});

// The hand-run core backup and the nightly dumps are both kept: newest means the newer
// of the two, never the core set just because its marker exists (#3403).
const HOUR = 1 / 24;
const NEWEST = {
  "a core marker that is only too old gives way to fresh nightly dumps": {
    populate: (root) => {
      writeCore(root, 19);
      writeDay(root, 3 * HOUR);
    },
    source: "daily",
    hours: 3,
    says: [
      "from the nightly dumps",
      "Not used: core backup older than 24 hours",
    ],
  },
  "nightly dumps newer than a fresh core set win": {
    populate: (root) => {
      writeCore(root, 5 * HOUR);
      writeDay(root, 2 * HOUR);
    },
    source: "daily",
    hours: 2,
    says: ["from the nightly dumps"],
  },
  "a core set newer than fresh nightly dumps wins": {
    populate: (root) => {
      writeCore(root, 1 * HOUR);
      writeDay(root, 4 * HOUR);
    },
    source: "core",
    hours: 1,
    says: ["from the core backup"],
  },
  "nightly dumps are as old as their earliest required one": {
    populate: (root) => {
      writeCore(root, 3 * HOUR);
      writeDay(root, 4 * HOUR, ["app_prod"]);
      writeDay(root, 2 * HOUR, ["eregister", "wxwatch"]);
    },
    source: "core",
    hours: 3,
    says: ["from the core backup"],
  },
  "an old core marker from before a database was required gives way": {
    populate: (root) => {
      const change = (marker) => ({
        ...marker,
        databases: marker.databases.slice(1),
      });
      writeCore(root, 19, { change });
      writeDay(root, 3 * HOUR);
    },
    source: "daily",
    hours: 3,
    says: ["from the nightly dumps"],
  },
  "an old core marker from before encryption gives way": {
    populate: (root) => {
      writeCore(root, 19, { suffix: "" });
      writeDay(root, 3 * HOUR);
    },
    source: "daily",
    hours: 3,
    says: ["from the nightly dumps", "Not used: core backup older than"],
  },
  "a fresh core set is used when the nightly dumps are too old": {
    populate: (root) => {
      writeCore(root, 1 * HOUR);
      writeDay(root, 30 * HOUR);
    },
    source: "core",
    hours: 1,
    says: ["from the core backup", "Not used: nightly dumps"],
  },
  "a fresh core set is used when a nightly dump is missing": {
    populate: (root) => {
      writeCore(root, 1 * HOUR);
      writeDay(root, 0, ["app_prod"]);
    },
    source: "core",
    hours: 1,
    says: ["from the core backup", "Not used: nightly dumps"],
  },
  "without a core marker the nightly dumps are used": {
    populate: (root) => writeDay(root, 3 * HOUR),
    source: "daily",
    hours: 3,
    says: ["from the nightly dumps"],
  },
};

for (const [label, { populate, source, hours, says }] of Object.entries(
  NEWEST
)) {
  test(`newest on production: ${label}`, () => {
    const run = drillRun({ populate });
    if (run.code !== 0) {
      fail(run.stdout + run.stderr);
    }
    const { backup, databases } = run.result;
    const age = (Date.now() - Date.parse(backup.taken_at)) / (HOUR * DAY_MS);
    if (backup.source !== source || Math.abs(age - hours) > 0.1) {
      fail(JSON.stringify(backup));
    }
    if (Object.keys(databases).sort().join() !== DATABASES.join()) {
      fail(`restored ${Object.keys(databases)}`);
    }
    for (const text of says) {
      if (!run.stdout.includes(text)) {
        fail(`missing "${text}" in ${run.stdout}`);
      }
    }
  });
}

const NOTHING_FRESH = {
  "both sources are too old": (root) => {
    writeCore(root, 19);
    writeDay(root, 30 * HOUR);
  },
  "the core set is too old and a nightly dump is missing": (root) => {
    writeCore(root, 19);
    writeDay(root, 0, ["app_prod"]);
  },
  "the core set is too old and there are no nightly dumps": (root) =>
    writeCore(root, 19),
  "there is no core marker and the nightly dumps are too old": (root) =>
    writeDay(root, 30 * HOUR),
};

for (const [label, populate] of Object.entries(NOTHING_FRESH)) {
  test(`newest on production fails when ${label}`, () => {
    const run = drillRun({ populate });
    if (run.code === 0 || run.result.passed || run.result.backup.source) {
      fail(run.stdout + run.stderr);
    }
    if (!run.stdout.includes("nightly dumps")) {
      fail(`the failure must name the source: ${run.stdout}`);
    }
    if (run.argv.some((a) => a[0] === "run")) {
      fail("nothing may be restored");
    }
  });
}

const withKey = (change) => (marker) => ({
  ...marker,
  databases: [
    { ...marker.databases[0], key: change(marker.databases[0].key) },
    ...marker.databases.slice(1),
  ],
});
const BAD_MARKERS = {
  "names another environment": (marker) => ({
    ...marker,
    environment: "staging",
  }),
  "names no environment": ({ environment: _, ...marker }) => marker,
  "lists no database": (marker) => ({ ...marker, databases: [] }),
  "lists a database twice": (marker) => ({
    ...marker,
    databases: [...marker.databases, marker.databases[0]],
  }),
  "points at another environment's dump": withKey((key) =>
    key.replace("production/", "staging/")
  ),
  "points outside the core folder": withKey(
    () => "production/core/../../etc/app_prod.dump.age"
  ),
  "points at another database's dump": withKey((key) =>
    key.replace("app_prod", "gms_cms")
  ),
  "has a line break in an object name": withKey((key) => `${key}\nx`),
  "mixes two backup sets": withKey((key) =>
    key.replace("aaaaaaaa", "bbbbbbbb")
  ),
  "finished before its set was started": (marker) => ({
    ...marker,
    completed_at: new Date(
      Date.parse(marker.completed_at) - 60 * 60 * 1000
    ).toISOString(),
  }),
  "has no completion time": ({ completed_at: _, ...marker }) => marker,
  "has a completion time that is not text": (marker) => ({
    ...marker,
    completed_at: 1,
  }),
  "has a completion time that is not a date": (marker) => ({
    ...marker,
    completed_at: "[not a date](https://example.invalid)",
  }),
  "has a completion time without a timezone": (marker) => ({
    ...marker,
    completed_at: marker.completed_at.slice(0, 19),
  }),
  "lists databases in another shape": (marker) => ({
    ...marker,
    databases: DATABASES,
  }),
  "says a database was absent": (marker) => ({
    ...marker,
    absent_before_provisioning: ["gms_cms"],
  }),
  "is a list": () => "[]",
  "is not JSON": () => "{",
};

for (const [label, change] of Object.entries(BAD_MARKERS)) {
  // An old marker gets no free pass: only a valid one may give way to the dumps.
  for (const daysAgo of [1 * HOUR, 19]) {
    const age = daysAgo > 1 ? "old" : "fresh";
    test(`newest on production fails when a ${age} core marker ${label}`, () => {
      const run = drillRun({
        populate: (root) => {
          writeCore(root, daysAgo, { change });
          writeDay(root, 2 * HOUR);
        },
      });
      if (run.code === 0 || !run.stdout.includes("drill stopped")) {
        fail(run.stdout + run.stderr);
      }
      if (run.stdout.includes("example.invalid")) {
        fail("the summary must not repeat text from the marker");
      }
      if (run.result.backup.source || run.argv.some((a) => a[0] === "run")) {
        fail("a bad marker must stop the drill before anything is restored");
      }
    });
  }
}

const NOT_PUBLISHED = {
  "is dated in the future": (marker) => ({
    ...marker,
    completed_at: new Date(Date.now() + DAY_MS).toISOString(),
  }),
  "leaves out a required database": (marker) => ({
    ...marker,
    databases: marker.databases.slice(1),
  }),
  "lists a dump that is not encrypted": withKey((key) =>
    key.replace(".age", "")
  ),
};

for (const [label, change] of Object.entries(NOT_PUBLISHED)) {
  // backup-core.py never publishes such a marker, so it is not an ordinary gap.
  test(`newest on production fails when a fresh core marker ${label}`, () => {
    const run = drillRun({
      populate: (root) => {
        writeCore(root, 1 * HOUR, { change });
        writeDay(root, 2 * HOUR);
      },
    });
    if (run.code === 0 || !run.stdout.includes("drill stopped")) {
      fail(run.stdout + run.stderr);
    }
  });
}

test("newest on production fails when an old set is given a new completion time", () => {
  const change = (marker) => ({
    ...marker,
    completed_at: new Date().toISOString(),
  });
  const run = drillRun({
    populate: (root) => {
      writeCore(root, 19, { change });
      writeDay(root, 2 * HOUR);
    },
  });
  if (run.code === 0 || !run.stdout.includes("does not match its set")) {
    fail(run.stdout + run.stderr);
  }
});

// Both backup jobs have uploaded only encrypted dumps since #2356.
const PLAIN = { suffix: "", content: "x" };
const NOT_ENCRYPTED = {
  "every nightly dump": (root) => writeDay(root, 2 * HOUR, DATABASES, PLAIN),
  "the newest dump of one database": (root) => {
    writeDay(root, 3 * HOUR);
    writeDay(root, 2 * HOUR, ["wxwatch"], PLAIN);
  },
  "an earlier dump that would not be picked": (root) => {
    writeDay(root, 4 * HOUR, ["wxwatch"], PLAIN);
    writeDay(root, 2 * HOUR);
  },
  "a nightly dump while the core set is newer": (root) => {
    writeCore(root, 1 * HOUR);
    writeDay(root, 2 * HOUR, DATABASES, PLAIN);
  },
  "a nightly dump while another is missing": (root) => {
    writeCore(root, 1 * HOUR);
    writeDay(root, 2 * HOUR, ["wxwatch"], PLAIN);
  },
};

for (const [label, populate] of Object.entries(NOT_ENCRYPTED)) {
  test(`newest on production fails when it finds unencrypted: ${label}`, () => {
    // With the owner's key and, like the scheduled job, without it.
    for (const key of [true, false]) {
      const run = drillRun({ populate, key });
      if (run.code === 0 || !run.stdout.includes("not encrypted: ")) {
        fail(run.stdout + run.stderr);
      }
      if (run.result.backup.source || run.argv.some((a) => a[0] === "run")) {
        fail("nothing may be picked or restored");
      }
    }
  });
}

test("newest on staging refuses an unencrypted core set", () => {
  const run = drillRun({
    environment: "staging",
    populate: (root) =>
      writeCore(root, 1 * HOUR, { environment: "staging", suffix: "" }),
  });
  if (run.code === 0 || !run.stdout.includes("not encrypted: app_prod")) {
    fail(run.stdout + run.stderr);
  }
});

// The last unencrypted nightly dump is from 12 December 2026 and the last hand-run core
// set that can be is from 13 December; both expire after 30 days.
const daysSince = (iso) => (Date.now() - Date.parse(iso)) / DAY_MS;
const OLDEST_PLAINTEXT = {
  "nightly dumps from before encryption are restored": {
    populate: (root) =>
      writeDay(root, daysSince("2026-12-12T16:08:05Z"), DATABASES, PLAIN),
    source: "daily",
  },
  "a core set from before encryption is restored": {
    populate: (root) =>
      writeCore(root, daysSince("2026-12-13T23:00:00Z"), { suffix: "" }),
    source: "core",
  },
  "later nightly dumps must be encrypted": {
    populate: (root) =>
      writeDay(root, daysSince("2026-12-14T00:00:00Z"), DATABASES, PLAIN),
  },
  "a later core set must be encrypted": {
    populate: (root) =>
      writeCore(root, daysSince("2026-12-14T00:00:00Z"), { suffix: "" }),
  },
  "nightly dumps uploaded later must be encrypted, whatever their name says": {
    populate: (root) =>
      writeDay(root, daysSince("2026-12-09T02:00:00Z"), DATABASES, {
        ...PLAIN,
        uploaded: new Date("2026-12-14T00:00:00Z"),
      }),
  },
  "a core set uploaded later must be encrypted, whatever its name says": {
    populate: (root) =>
      writeCore(root, daysSince("2026-12-09T02:00:00Z"), {
        suffix: "",
        uploaded: new Date("2026-12-14T00:00:00Z"),
      }),
  },
  "one dump uploaded later to an old set must be encrypted": {
    populate: (root) => {
      const then = daysSince("2026-12-12T16:08:05Z");
      writeDay(root, then, DATABASES.slice(1), PLAIN);
      const uploaded = new Date("2026-12-14T00:00:00Z");
      writeDay(root, then, DATABASES.slice(0, 1), { ...PLAIN, uploaded });
    },
  },
};

for (const [label, { populate, source }] of Object.entries(OLDEST_PLAINTEXT)) {
  test(`--pick oldest: ${label}`, () => {
    const run = drillRun({ flags: ["--pick", "oldest"], populate });
    const restored = run.argv.some((a) => a[0] === "run");
    if (source) {
      if (run.code !== 0 || run.result.backup.source !== source || !restored) {
        fail(run.stdout + run.stderr);
      }
      return;
    }
    if (run.code === 0 || restored || !run.stdout.includes("not encrypted: ")) {
      fail(run.stdout + run.stderr);
    }
  });
}

test("--pick oldest reads the upload time in the form either AWS CLI version prints", () => {
  const oldest = (uploaded, env) =>
    drillRun({
      aws: true,
      env,
      flags: ["--pick", "oldest"],
      populate: (root) =>
        writeDay(root, daysSince("2026-12-09T02:00:00Z"), DATABASES, {
          ...PLAIN,
          uploaded: new Date(uploaded),
        }),
    });
  for (const env of [{}, { FAKE_DATES: "%a, %d %b %Y %H:%M:%S GMT" }]) {
    const before = oldest("2026-12-13T23:59:59Z", env);
    if (before.code !== 0) {
      fail(before.stdout + before.stderr);
    }
    const after = oldest("2026-12-14T00:00:00Z", env);
    if (after.code === 0 || !after.stdout.includes("not encrypted: ")) {
      fail(after.stdout + after.stderr);
    }
  }
  // Without a time it cannot be shown to be old enough.
  const unknown = oldest("2026-12-13T23:59:59Z", { FAKE_DATES: "None" });
  if (unknown.code === 0 || !unknown.stdout.includes("drill stopped")) {
    fail(unknown.stdout + unknown.stderr);
  }
});

test("--pick oldest refuses an unencrypted dump that changes before it is downloaded", () => {
  const oldest = (env) =>
    drillRun({
      aws: true,
      env,
      flags: ["--pick", "oldest"],
      populate: (root) =>
        writeDay(root, daysSince("2026-12-12T16:08:05Z"), DATABASES, PLAIN),
    });
  const same = oldest({});
  if (same.code !== 0) {
    fail(same.stdout + same.stderr);
  }
  const changed = oldest({ FAKE_CHANGED: "eregister" });
  if (changed.code === 0 || !changed.stdout.includes("not encrypted: ")) {
    fail(changed.stdout + changed.stderr);
  }
  if (changed.argv.some((a) => a[0] === "run")) {
    fail("nothing may be restored");
  }
});

test("choosing and downloading the backup stops at a time limit", () => {
  for (const [pick, waits] of [
    ["newest", "list-objects-v2"],
    ["oldest", "head-object"],
    ["newest", "cp"],
  ]) {
    const started = Date.now();
    const run = drillRun({
      aws: true,
      env: { FAKE_WAIT: waits },
      flags: ["--pick", pick],
      limits: { DOWNLOAD_SECONDS: 1 },
    });
    if (
      run.code === 0 ||
      !run.stdout.includes("Choosing and downloading the backup took longer") ||
      run.argv.some((a) => a[0] === "run") ||
      Date.now() - started > 9000
    ) {
      fail(run.stdout + run.stderr);
    }
  }
  python("assert drill.DOWNLOAD_SECONDS == 15 * 60");
});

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

test("the time limit ends with the download", () => {
  const run = drillRun({
    aws: true,
    limits: { DOWNLOAD_SECONDS: 5 },
    env: { FAKE_CHECK_ALARM_HANDOFF: "1" },
  });
  const restores = run.argv.filter((args) =>
    args.includes("pg_restore")
  ).length;
  const downloads = copied(run).filter((key) =>
    key.endsWith(".dump.age")
  ).length;
  if (
    run.code !== 0 ||
    downloads !== DATABASES.length ||
    restores !== DATABASES.length
  ) {
    fail(
      `Downloaded ${downloads} and restored ${restores} of ${DATABASES.length} databases.\n${run.stdout}${run.stderr}`
    );
  }
});

test("a migration revision that is not a plain name fails the drill and is not shown", () => {
  for (const revision of [
    "h1 | **PASSED**",
    "<b>h1</b>",
    "h1`",
    "h".repeat(65),
  ]) {
    for (const pick of ["newest", "oldest"]) {
      const run = drillRun({
        env: { FAKE_REVISION: revision },
        flags: ["--pick", pick],
      });
      if (
        run.code === 0 ||
        !run.stdout.includes(
          "has a migration revision that is not a plain name"
        )
      ) {
        fail(run.stdout + run.stderr);
      }
      if ((run.stdout + JSON.stringify(run.result)).includes(revision)) {
        fail("the revision may not be shown");
      }
    }
  }
});

const HALF_MIB = SEALED + "x".repeat(512 * 1024);
const threeHalves = (root) =>
  writeDay(root, 0, DATABASES, { suffix: ".age", content: HALF_MIB });

test("the size of the whole set is reported and limited", () => {
  const under = drillRun({
    populate: threeHalves,
    flags: ["--max-download-mib", "2"],
  });
  if (
    under.code !== 0 ||
    under.result.backup.download_bytes !== 3 * HALF_MIB.length ||
    !under.stdout.includes("Download: 1.5 MiB of the 2 MiB limit")
  ) {
    fail(under.stdout + under.stderr);
  }
  const over = drillRun({
    populate: threeHalves,
    flags: ["--max-download-mib", "1"],
  });
  if (
    over.code === 0 ||
    !over.stdout.includes("over the 1 MiB download limit") ||
    !over.stdout.includes("docs/operations/restore-drill.md")
  ) {
    fail(over.stdout + over.stderr);
  }
});

const copied = (run) => run.aws.filter((a) => a[1] === "cp").map((a) => a[2]);

test("through the bucket commands, every size is read before the first dump is downloaded", () => {
  const populate = (root) => {
    writeCore(root, 19);
    writeDay(root, 2 * HOUR);
  };
  const run = drillRun({ aws: true, populate });
  if (run.code !== 0 || run.result.backup.source !== "daily") {
    fail(run.stdout + run.stderr);
  }
  const steps = run.aws.map((a) => (a[1] === "cp" ? a[2] : a[1]));
  const firstDump = steps.findIndex((step) => step.endsWith(".dump.age"));
  if (
    copied(run).length !== 1 + DATABASES.length ||
    steps.slice(firstDump).some((step) => step === "head-object")
  ) {
    fail(steps.join("\n"));
  }
  // The default limit leaves room to grow: about 3 MiB in December 2026.
  const size = (mib) => ({
    FAKE_SIZES: JSON.stringify({ app_prod: mib * 1024 * 1024 }),
  });
  const large = drillRun({ aws: true, populate, env: size(500) });
  if (large.code !== 0) {
    fail(large.stdout + large.stderr);
  }
  const tooLarge = drillRun({ aws: true, populate, env: size(513) });
  if (
    tooLarge.code === 0 ||
    !tooLarge.stdout.includes("over the 512 MiB download limit") ||
    copied(tooLarge).some((key) => key.endsWith(".dump.age"))
  ) {
    fail(tooLarge.stdout + copied(tooLarge).join("\n"));
  }
});

test("a download cannot grow past the size that was read", () => {
  const large = SEALED + "x".repeat(3 * 1024 * 1024);
  const run = drillRun({
    aws: true,
    populate: (root) =>
      writeDay(root, 2 * HOUR, DATABASES, { suffix: ".age", content: large }),
    env: { FAKE_SIZES: JSON.stringify({ app_prod: 100 }) },
  });
  if (run.code === 0 || !run.stdout.includes("aws exited with")) {
    fail(run.stdout + run.stderr);
  }
  if (run.argv.some((a) => a[0] === "run")) {
    fail("nothing may be restored");
  }
});

test("a set with far more databases than exist is refused before any size is read", () => {
  const extra = Array.from({ length: 48 }, (_, i) => `extra_${i}`);
  const run = drillRun({
    aws: true,
    populate: (root) => writeDay(root, 2 * HOUR, [...DATABASES, ...extra]),
  });
  if (run.code === 0 || !run.stdout.includes("lists 51 databases")) {
    fail(run.stdout + run.stderr);
  }
  if (run.aws.some((a) => a[1] === "head-object" || a[1] === "cp")) {
    fail("nothing may be measured or downloaded");
  }
  const oldest = drillRun({
    aws: true,
    flags: ["--pick", "oldest"],
    populate: (root) =>
      writeDay(
        root,
        daysSince("2026-12-12T16:08:05Z"),
        [...DATABASES, ...extra],
        PLAIN
      ),
  });
  if (
    !oldest.stdout.includes("lists 51 databases") ||
    oldest.aws.some((a) => a[1] === "head-object" || a[1] === "cp")
  ) {
    fail(oldest.stdout + oldest.stderr);
  }
});

test("a marker far larger than any real one is refused before it is downloaded", () => {
  for (const flags of [[], ["--pick", "oldest"]]) {
    const run = drillRun({
      aws: true,
      flags,
      populate: (root) => {
        writeCore(root, 1 * HOUR);
        writeDay(root, 2 * HOUR);
      },
      env: { FAKE_SIZES: JSON.stringify({ "success.json": 2 * 1024 * 1024 }) },
    });
    if (
      run.code === 0 ||
      !run.stdout.includes("marker is larger than") ||
      copied(run).length
    ) {
      fail(run.stdout + run.stderr);
    }
  }
});

test("newest on production says when there is no core marker", () => {
  const run = drillRun();
  if (!run.stdout.includes("Not used: core backup, no marker found")) {
    fail(run.stdout + run.stderr);
  }
});

test("newest on production fails on a nightly dump dated in the future", () => {
  const run = drillRun({
    populate: (root) => {
      writeCore(root, 1 * HOUR);
      writeDay(root, 2 * HOUR);
      const day = new Date().toISOString().slice(0, 10).replaceAll("-", "/");
      const folder = join(root, "production", day);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "app_prod_20990101_000000.dump.age"), SEALED);
    },
  });
  if (run.code === 0 || !run.stdout.includes("dated in the future")) {
    fail(run.stdout + run.stderr);
  }
});

test("newest on production fails on a future-dated dump even when another is missing", () => {
  const run = drillRun({
    populate: (root) => {
      writeCore(root, 1 * HOUR);
      const day = new Date().toISOString().slice(0, 10).replaceAll("-", "/");
      const folder = join(root, "production", day);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "app_prod_20990101_000000.dump.age"), SEALED);
    },
  });
  if (run.code === 0 || !run.stdout.includes("dated in the future")) {
    fail(run.stdout + run.stderr);
  }
});

test("a bucket error while looking for the core marker is never read as no marker", () => {
  python(`
import os, subprocess
os.environ |= {"DO_SPACES_BUCKET": "b", "DO_SPACES_ENDPOINT": "https://example.invalid", "AWS_ACCESS_KEY_ID": "x"}
source = drill.Source("production")
key = "production/core/latest-success.json"
def answer(code, stdout):
    def fake(args, check=True, **kwargs):
        if code and check:
            raise subprocess.CalledProcessError(code, args)
        return subprocess.CompletedProcess(args, code, stdout, "")
    drill.run = fake
answer(0, '["production/core/latest-success.json"]')
assert source.exists(key)
for listing in ("null", "", '["production/core/latest-success.json.bak"]'):
    answer(0, listing)
    assert not source.exists(key), listing
answer(254, "")
try:
    source.exists(key)
except subprocess.CalledProcessError:
    pass
else:
    raise AssertionError("an access error looked like a missing marker")
`);
});

test("newest on staging still reads only its core marker", () => {
  const staging = (daysAgo, change) =>
    drillRun({
      environment: "staging",
      populate: (root) => {
        writeCore(root, daysAgo, { environment: "staging", change });
        // Production's dumps in the same bucket are never a staging backup.
        writeDay(root, 0);
      },
    });
  const fresh = staging(1 * HOUR);
  if (
    fresh.code !== 0 ||
    fresh.result.backup.source !== "core" ||
    !fresh.result.backup.taken_at
  ) {
    fail(fresh.stdout + fresh.stderr);
  }
  const partial = staging(1 * HOUR, (marker) => ({
    ...marker,
    databases: marker.databases.slice(0, 1),
  }));
  if (partial.code !== 0) {
    fail(partial.stdout + partial.stderr);
  }
  const old = staging(2);
  if (old.code === 0 || !old.stdout.includes("older than 24 hours")) {
    fail(old.stdout + old.stderr);
  }
  const none = drillRun({ environment: "staging" });
  if (none.code === 0 || !none.stdout.includes("No backup marker found")) {
    fail(none.stdout + none.stderr);
  }
});

test("--pick oldest restores the oldest complete day and skips an incomplete one", () => {
  const populate = (root) => {
    writeDay(root, 31, ["app_prod"]);
    writeDay(root, 29);
    writeDay(root, 0);
  };
  // The code head moved on since the old copy was taken: newest would call that drift.
  const heads = { ...HEADS, alembic_version: "h2" };
  const oldest = drillRun({ flags: ["--pick", "oldest"], populate, heads });
  if (oldest.code !== 0) {
    fail(oldest.stdout + oldest.stderr);
  }
  const { backup } = oldest.result;
  if (
    backup.pick !== "oldest" ||
    backup.age_days !== 29 ||
    backup.skipped_incomplete !== 1
  ) {
    fail(JSON.stringify(backup));
  }
  if (!oldest.stdout.includes("oldest complete set")) {
    fail(oldest.stdout);
  }
  const newest = drillRun({ populate, heads });
  if (newest.code === 0 || !newest.stdout.includes("migration drift")) {
    fail("newest must still require the code head");
  }
});

test("--pick oldest reads the backup-core sets of a marker layout", () => {
  const populate = (root) => {
    const core = join(root, "staging", "core");
    const batches = [
      [40, "aaaaaaaa", false],
      [20, "bbbbbbbb", true],
      [1, "cccccccc", true],
    ];
    for (const [daysAgo, suffix, complete] of batches) {
      const when = new Date(Date.now() - daysAgo * DAY_MS);
      const name = `${when.toISOString().replace(/[-:]/gu, "").slice(0, 15)}Z-${suffix}`;
      mkdirSync(join(core, name), { recursive: true });
      const databases = DATABASES.map((database) => ({
        database,
        key: `staging/core/${name}/${database}.dump.age`,
      }));
      for (const database of DATABASES) {
        writeFileSync(join(core, name, `${database}.dump.age`), SEALED);
      }
      const marker = JSON.stringify({
        environment: "staging",
        completed_at: when.toISOString(),
        databases,
        absent_before_provisioning: [],
      });
      if (complete) {
        writeFileSync(join(core, name, "success.json"), marker);
        writeFileSync(join(core, "latest-success.json"), marker);
      }
    }
  };
  const run = drillRun({
    environment: "staging",
    flags: ["--pick", "oldest"],
    populate,
  });
  if (run.code !== 0) {
    fail(run.stdout + run.stderr);
  }
  const { backup } = run.result;
  if (backup.age_days !== 20 || backup.skipped_incomplete !== 1) {
    fail(JSON.stringify(backup));
  }
});

test("--pick oldest also considers the daily dumps once a core marker exists (#2128)", () => {
  const heads = { ...HEADS, alembic_version: "h2" };
  // Daily dumps older than the first core set: they are the oldest copy kept.
  const older = drillRun({
    flags: ["--pick", "oldest"],
    heads,
    populate: (root) => {
      writeDay(root, 29);
      writeCore(root, 2);
    },
  });
  if (
    older.code !== 0 ||
    older.result.backup.age_days !== 29 ||
    older.result.backup.source !== "daily"
  ) {
    fail(older.stdout + older.stderr + JSON.stringify(older.result?.backup));
  }
  // A core set older than every daily dump wins instead.
  const newer = drillRun({
    flags: ["--pick", "oldest"],
    heads,
    populate: (root) => {
      writeCore(root, 20);
      writeDay(root, 3);
    },
  });
  if (
    newer.code !== 0 ||
    newer.result.backup.age_days !== 20 ||
    newer.result.backup.source !== "core"
  ) {
    fail(newer.stdout + newer.stderr + JSON.stringify(newer.result?.backup));
  }
});

test("--pick oldest with no complete set fails and says so", () => {
  const run = drillRun({
    flags: ["--pick", "oldest"],
    populate: (root) => writeDay(root, 3, ["app_prod"]),
  });
  if (run.code === 0 || !run.stdout.includes("No complete backup set found")) {
    fail(run.stdout + run.stderr);
  }
});

test("--pick oldest refuses the API check and unknown picks are refused", () => {
  for (const flags of [
    ["--pick", "oldest", ...["--api-check", "--api-image", "x"]],
    ["--pick", "middle"],
  ]) {
    const run = spawnSync(
      "python3",
      [
        "scripts/production/restore-drill.py",
        "production",
        "--heads",
        "x",
        ...flags,
      ],
      { encoding: "utf8" }
    );
    if (run.status === 0 || !run.stderr.includes("--pick")) {
      fail(`accepted ${flags.join(" ")}`);
    }
  }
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

const databaseRun = (run) =>
  run.argv.find((a) => a[0] === "run" && a.includes("POSTGRES_PASSWORD"));
const tmpfsTargets = (command) =>
  command
    .map((value, index) => (command[index - 1] === "--tmpfs" ? value : null))
    .filter(Boolean)
    .map((value) => value.split(":")[0]);

test("the throwaway database gets tmpfs at every path its image declares as a volume", () => {
  // postgres:17 declares .../data and postgres:18 declares the parent. A fixed path is
  // wrong for one of them: 17 would keep restored data in a disk-backed anonymous volume
  // and 18 refuses to start with a volume at the old path.
  for (const volumes of [
    '{"/var/lib/postgresql/data":{}}',
    '{"/var/lib/postgresql":{}}',
  ]) {
    const run = drillRun({ env: { FAKE_IMAGE_VOLUMES: volumes } });
    if (run.code !== 0) {
      fail(run.stdout + run.stderr);
    }
    const start = databaseRun(run);
    if (!start) {
      fail("the throwaway database was never started");
    }
    const wanted = Object.keys(JSON.parse(volumes));
    const data = tmpfsTargets(start).filter((path) =>
      path.startsWith("/var/lib")
    );
    if (JSON.stringify(data) !== JSON.stringify(wanted)) {
      fail(`expected tmpfs at ${wanted}, got ${data}`);
    }
    if (start.some((x) => x.startsWith("PGDATA"))) {
      fail("a PGDATA override came back");
    }
  }
});

const valuesOf = (command, flag) =>
  command.filter((_, index) => command[index - 1] === flag);
const MIB = { m: 1, g: 1024 };
const inMib = (size) => Number(size.slice(0, -1)) * MIB[size.at(-1)];

function assertCoreFileLimit(command, image) {
  const core = valuesOf(command.slice(0, image), "--ulimit").filter((limit) =>
    limit.startsWith("core=")
  );
  if (core.join(" ") !== "core=0:0") {
    fail(`Expected core=0:0 before the image, got ${core.join(" ") || "none"}`);
  }
}

test("the throwaway database is bounded: no network, memory, CPU, processes", () => {
  const start = databaseRun(drillRun());
  assertCoreFileLimit(
    start,
    start.findIndex((arg) => arg.startsWith("postgres:18@"))
  );
  if (JSON.stringify(valuesOf(start, "--network")) !== '["none"]') {
    fail(`network: ${valuesOf(start, "--network")}`);
  }
  if (start.includes("-p") || start.includes("--publish")) {
    fail("the database publishes a port");
  }
  const [memory] = valuesOf(start, "--memory");
  const [swap] = valuesOf(start, "--memory-swap");
  // The production host has 3.8 GB, and its services use about 2.2 GB of it.
  if (!(memory && inMib(memory) <= 1024 && swap === memory)) {
    fail(`memory ${memory}, with swap ${swap}`);
  }
  // Two CPUs, one of them always left to production.
  if (valuesOf(start, "--cpus")[0] !== "1") {
    fail(`CPUs: ${valuesOf(start, "--cpus")}`);
  }
  const pids = Number(valuesOf(start, "--pids-limit")[0]);
  if (!(pids > 0 && pids <= 200)) {
    fail(`processes: ${pids}`);
  }
  if (valuesOf(start, "--security-opt")[0] !== "no-new-privileges") {
    fail("the database may gain privileges");
  }
  // Nothing it writes stays on the host's disk, except a log of a fixed size.
  if (
    !start.includes("--read-only") ||
    valuesOf(start, "--log-opt").join(" ") !== "max-size=10m max-file=1"
  ) {
    fail("the database may fill the host's disk");
  }
  // The data lives in memory, so it has to fit under that limit with room for the server:
  // a full disk is a clear error, a killed process is not.
  const mounts = valuesOf(start, "--tmpfs");
  if (mounts.some((mount) => !mount.includes("size="))) {
    fail(`a mount without a size: ${mounts}`);
  }
  const size = mounts.at(-1).split("size=")[1];
  if (!(inMib(size) <= inMib(memory) - 256)) {
    fail(`data ${size} of memory ${memory}`);
  }
  // The write-ahead log takes its share of that data limit: a small one.
  const command = start.slice(start.indexOf("postgres"));
  if (command.join(" ") !== "postgres -c max_wal_size=128MB") {
    fail(`server: ${command.join(" ")}`);
  }
});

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

test("the API container is bounded, and ends itself as well", () => {
  const start = apiRunCommand(drillRun({ flags: API }));
  const [memory] = valuesOf(start, "--memory");
  if (
    !(memory && inMib(memory) <= 1024) ||
    valuesOf(start, "--memory-swap")[0] !== memory
  ) {
    fail(`memory ${memory}, with swap ${valuesOf(start, "--memory-swap")}`);
  }
  // With the database's one CPU, half of one is left to production.
  if (valuesOf(start, "--cpus")[0] !== "0.5") {
    fail(`CPUs: ${valuesOf(start, "--cpus")}`);
  }
  const pids = Number(valuesOf(start, "--pids-limit")[0]);
  if (!(pids > 0 && pids <= 200)) {
    fail(`processes: ${pids}`);
  }
  if (
    !start.includes("--read-only") ||
    valuesOf(start, "--tmpfs").join(" ") !== "/tmp:rw,size=64m" ||
    valuesOf(start, "--log-opt").join(" ") !== "max-size=10m max-file=1"
  ) {
    fail("the API may fill the host's disk");
  }
  const image = start.indexOf("ghcr.io/x/y:production-sha-1");
  assertCoreFileLimit(start, image);
  const [kill, seconds, ...command] = start.slice(image + 1);
  if (
    valuesOf(start.slice(0, image), "--entrypoint")[0] !== "timeout" ||
    kill !== "--kill-after=30" ||
    command.join(" ") !== "uvicorn src.main:app"
  ) {
    fail(start.join(" "));
  }
  python(`assert drill.RESTORE_SECONDS < ${seconds} <= 60 * 60`);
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

test("--memory and --tmpfs-size replace the database's limits", () => {
  const start = databaseRun(
    drillRun({ flags: ["--memory", "3g", "--tmpfs-size", "2g"] })
  );
  if (
    valuesOf(start, "--memory")[0] !== "3g" ||
    valuesOf(start, "--memory-swap")[0] !== "3g" ||
    !valuesOf(start, "--tmpfs").at(-1).endsWith("size=2g")
  ) {
    fail(start.join(" "));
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

test("a restore that outgrows its disk says so and never quotes the error", () => {
  const full = drillRun({
    env: { FAKE_RESTORE_ERROR: "COPY staff: hunter2: No space left on device" },
  });
  if (full.code === 0 || !full.stdout.includes("over --tmpfs-size")) {
    fail(full.stdout);
  }
  const other = drillRun({
    env: { FAKE_RESTORE_ERROR: "COPY staff: hunter2" },
  });
  if (other.code === 0 || other.stdout.includes("--tmpfs-size")) {
    fail(other.stdout);
  }
  for (const run of [full, other]) {
    if ((run.stdout + run.stderr).includes("hunter2")) {
      fail("the error text reached the output");
    }
  }
});

test("a command that writes far more than any real one is stopped, not kept in memory", () => {
  for (const FAKE_FLOOD of ["pg_restore", "psql"]) {
    const run = drillRun({ env: { FAKE_FLOOD } });
    if (
      run.code === 0 ||
      !run.stdout.includes("docker wrote more than 4 MiB of output") ||
      (run.stdout + run.stderr).includes("hunter2") ||
      !removedDatabase(run)
    ) {
      fail(run.stdout.slice(0, 2000) + run.stderr.slice(0, 2000));
    }
  }
});

test("captured output is whole up to its limit, from both pipes together", () => {
  python(`
import sys
def write(out, err, code=0):
    script = f"import sys; sys.stdout.write('o' * {out}); sys.stderr.write('e' * {err}); sys.exit({code})"
    return drill.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
half = drill.MAX_OUTPUT_BYTES // 2
result = write(half, half, code=3)
assert (result.stdout, result.stderr, result.returncode) == ("o" * half, "e" * half, 3)
for sizes in ((half, half + 1), (2 * half + 1, 0), (0, 2 * half + 1)):
    try:
        write(*sizes)
    except RuntimeError as error:
        assert "wrote more than 4 MiB" in str(error)
    else:
        raise AssertionError(sizes)
try:
    drill.run([sys.executable, "-c", "raise SystemExit(3)"], capture_output=True)
except drill.subprocess.CalledProcessError as error:
    assert error.returncode == 3
else:
    raise AssertionError("a failed command passed")
`);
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

test("no command of the drill may write a core file on the host", () => {
  python(`
import resource, subprocess
hard = resource.getrlimit(resource.RLIMIT_CORE)[1]
resource.setrlimit(resource.RLIMIT_CORE, (hard, hard))
def limits():
    return subprocess.check_output(["sh", "-c", "ulimit -Sc; ulimit -Hc"], text=True).split()
if hard:
    assert limits() != ["0", "0"], limits()
drill.drill = lambda args: limits()
found = drill.main(["production", "--heads", "{}"])
assert found == ["0", "0"], found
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

test("a disk-backed mount on the throwaway database fails the drill and is removed with its volume", () => {
  const run = drillRun({
    env: {
      FAKE_MOUNTS:
        '[{"Type":"volume","Destination":"/var/lib/postgresql/data"}]',
    },
  });
  if (run.code === 0) {
    fail("a disk-backed mount passed");
  }
  if (!`${run.stdout}${run.stderr}`.includes("disk-backed storage")) {
    fail("the failure did not say why");
  }
  const removed = run.argv.find(
    (a) => a[0] === "rm" && a.includes("-f") && a.includes("-v")
  );
  if (!removed) {
    fail("the container was not removed together with its volumes");
  }
});

test("an image that declares no data volume fails the drill", () => {
  const run = drillRun({ env: { FAKE_IMAGE_VOLUMES: "null" } });
  if (run.code === 0) {
    fail("an image with no data volume passed");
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
const TABLE_LINE_WORDS = /ter2|\u0665/u;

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

test("a database that cannot be created is reported without the tool's words", () => {
  const run = drillRun({ env: { FAKE_CREATEDB_ERROR: "hunter2" } });
  if (run.code === 0 || !run.stdout.includes("docker exited with 1")) {
    fail(run.stdout);
  }
  if ((run.stdout + run.stderr).includes("hunter2") || !removedDatabase(run)) {
    fail("createdb's error was printed, or the database was left");
  }
});

test("only plain table names and row counts are reported", () => {
  for (const line of [
    "public.hunter2 <b>|5",
    'public."hunter2"|5',
    "public.staff|hunter2",
    "public.staff|-5",
    "public.staff|\u0665",
    "hunter2|5",
    "public.staff",
    "public.hun\nter2|5",
  ]) {
    const run = drillRun({ env: { FAKE_COUNTS: line } });
    if (
      run.code === 0 ||
      !run.stdout.includes("has a table without a plain name or row count")
    ) {
      fail(`${line}: ${run.stdout}`);
    }
    const said = run.stdout + run.stderr + JSON.stringify(run.result);
    if (TABLE_LINE_WORDS.test(said)) {
      fail(`${line} was repeated`);
    }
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

const NEXT_IMAGE = `ghcr.io/x/y@sha256:${"a".repeat(64)}`;
const REHEARSE = ["--rehearse-image", NEXT_IMAGE];
const DOMAINS = [
  "wxproducts",
  "wxwatch",
  "eregister",
  "janitorial",
  "transport",
];
const RELEASE = {
  alembic_version: "h1",
  ...Object.fromEntries(
    DOMAINS.map((name) => [`${name}_alembic_version`, "h1"])
  ),
};

function rehearse(env = {}, options = {}) {
  const run = drillRun({
    flags: REHEARSE,
    env: { FAKE_HISTORIES: "1", ...env },
    heads: RELEASE,
    populate: (root) => writeDay(root, 0, ["app_prod", ...DOMAINS]),
    ...options,
  });
  const output = run.stdout + run.stderr + JSON.stringify(run.result);
  assert.ok(!output.toLowerCase().includes("hunter2"));
  return run;
}

const rehearsalStart = (run) =>
  run.argv.find((a) => a[0] === "run" && a.includes(NEXT_IMAGE));
const migrationCommands = (run) =>
  run.argv
    .filter(
      (a) =>
        a[0] === "exec" &&
        a.some((x) => x.startsWith("restore-drill-rehearsal-"))
    )
    .map((a) => a.at(-1));
const PRESTART = "scripts/prestart.sh";
const LIVE_REHEARSAL_IMAGE =
  /^image=\$\{REHEARSAL_IMAGE:-(postgres:17@sha256:[0-9a-f]{64})\}$/mu;
const PRESTART_SETTINGS =
  /^ {2}prestart:\n.*?^ {4}environment:\n(.*?)^ {4}\w/msu;
const SETTING_LINE = /^ {6}([A-Z_]+): (.*)$/gmu;
const LIKE_LIVE = [
  "EREGISTER_DB_NAME",
  "WXPRODUCTS_DB_NAME",
  "ORG_SECRET_ENCRYPTION_KEYS",
  "MIGRATION_LOCK_TIMEOUT",
  "DB_IDLE_IN_TRANSACTION_TIMEOUT",
];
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

test("a rehearsal runs on the PostgreSQL that production runs, and says so", () => {
  const live = readFileSync(
    "scripts/production/restore-live-rehearsal.sh",
    "utf8"
  );
  const image = live.match(LIVE_REHEARSAL_IMAGE)[1];
  for (const flags of [REHEARSE, [...REHEARSE, "--image", image]]) {
    const run = rehearse(
      { CORE_POSTGRES_IMAGE: "postgres:18@sha256:another" },
      { flags }
    );
    assert.equal(run.code, 0, run.stdout + run.stderr);
    assert.ok(databaseRun(run).includes(image));
    assert.equal(run.result.rehearsal.postgres_image, image);
    assert.ok(run.stdout.includes(`PostgreSQL: \`${image}\``));
  }
  // The ordinary drill keeps its own images.
  const ordinary = drillRun({ flags: ["--image", image] });
  assert.equal(ordinary.code, 2);
  assert.ok(ordinary.stderr.includes("--image must be one of"));
  assert.deepEqual(ordinary.argv, []);
  assert.ok(databaseRun(drillRun()).some((x) => x.startsWith("postgres:18@")));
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

test("the rehearsal container is bounded and has no way out", () => {
  const run = rehearse();
  const start = rehearsalStart(run);
  const db = databaseRun(run);
  const network = run.argv.find((a) => a[0] === "network" && a[1] === "create");
  assert.ok(run.argv.indexOf(network) < run.argv.indexOf(db));
  assert.ok(network.includes("--internal"));
  assert.ok(
    network.includes("com.docker.network.bridge.gateway_mode_ipv4=isolated")
  );
  assert.deepEqual(valuesOf(db, "--network"), [network.at(-1)]);
  assert.deepEqual(valuesOf(db, "--network-alias"), ["drill-db"]);
  assert.ok(
    valuesOf(start, "--name")[0].startsWith("restore-drill-rehearsal-")
  );
  for (const [flag, value] of [
    ["--memory", "768m"],
    ["--memory-swap", "768m"],
    ["--cpus", "1"],
    ["--pids-limit", "100"],
    ["--pull", "never"],
    ["--network", network.at(-1)],
    ["--entrypoint", "timeout"],
    ["--security-opt", "no-new-privileges"],
    ["--cap-drop", "ALL"],
    ["--tmpfs", "/tmp:rw,size=64m"],
    ["--label", valuesOf(db, "--label")[0]],
  ]) {
    assert.deepEqual(valuesOf(start, flag), [value]);
  }
  assert.ok(start.includes("--read-only"));
  assert.ok(
    !start.some((x) =>
      ["-v", "-p", "--volume", "--mount", "--publish"].includes(x)
    )
  );
  const [kill, seconds, command] = start.slice(start.indexOf(NEXT_IMAGE) + 1);
  assert.equal(kill, "--kill-after=30");
  assert.equal(command, "sleep");
  python(`assert drill.RESTORE_SECONDS < ${seconds} <= 60 * 60`);
});

test("a rehearsal restores and migrates each domain database as its ordinary owner", () => {
  const run = rehearse();
  const owners = {
    app_prod: "postgres",
    ...Object.fromEntries(DOMAINS.map((name) => [name, `${name}_owner`])),
  };
  for (const [database, owner] of Object.entries(owners)) {
    const command = (name) =>
      run.argv.find((a) => a.includes(name) && a.at(-1) === database);
    assert.deepEqual(valuesOf(command("createdb"), "-O"), [owner]);
    assert.deepEqual(valuesOf(command("pg_restore"), "-U"), [owner]);
  }
  // Production's prestart service uses the administrator for the main database.
  const plain = valuesOf(rehearsalStart(run), "-e");
  assert.ok(plain.includes("POSTGRES_USER=postgres"));
  for (const domain of DOMAINS) {
    const url = new URL(run.passedEnv[`${domain.toUpperCase()}_DATABASE_URL`]);
    assert.equal(url.username, `${domain}_owner`);
    assert.notEqual(url.password, run.passedEnv.POSTGRES_PASSWORD);
    assert.equal(url.host + url.pathname, `drill-db:5432/${domain}`);
    assert.ok(!JSON.stringify(run.argv).includes(url.password));
  }
});

test("a rehearsal stops before restoring when live has an object of another owner", () => {
  const lists = (run) => run.argv.filter((a) => a.includes("--list"));
  const good = rehearse();
  assert.equal(lists(good).length, DOMAINS.length);
  assert.ok(
    good.argv.findLastIndex((a) => a.includes("--list")) <
      good.argv.findIndex((a) => a.includes("createdb"))
  );
  const reason = "not owned by the login that migrates it";
  for (const [line, name] of [
    ["7; 1259 9 TABLE public by_hand other", "table public.by_hand"],
    ["7; 1259 9 SEQUENCE public by_seq other", "sequence public.by_seq"],
    [
      "7; 1259 9 MATERIALIZED VIEW s totals other",
      "materialized view s.totals",
    ],
    ["7; 1247 9 TYPE public kind other", "type public.kind"],
    ["7; 1255 9 FUNCTION public f(integer, text) other", "function public.f"],
    ["7; 1255 9 PROCEDURE public tidy() other", "procedure public.tidy"],
    [
      "7; 1255 9 AGGREGATE public total(integer) other",
      "aggregate public.total",
    ],
    ["7; 2615 9 SCHEMA - extra other", "schema extra"],
    ["7; 2615 2200 SCHEMA - public other", "schema public"],
    ["7; 3381 9 STATISTICS public st other", "statistics public.st"],
    ["7; 2617 9 OPERATOR public === other", "operator (not a plain name)"],
    ["7; 1259 9 TABLE public hunter2-table other", "table (not a plain name)"],
  ]) {
    const run = rehearse({ FAKE_OWNERS: line });
    assert.equal(run.code, 1);
    assert.ok(run.stdout.includes(`${reason}: ${name}\n`), run.stdout);
    assert.ok(!run.argv.some((a) => a.includes("createdb")));
    assert.ok(removedDatabase(run) && removedNetwork(run));
  }
  // What the login may change all the same, and lines without an owner of their own.
  const other = rehearse({
    FAKE_OWNERS: [
      "5; 2615 2200 SCHEMA - public pg_database_owner",
      "7; 0 0 ACL - SCHEMA public pg_database_owner",
      "7; 1255 9 FUNCTION public f(integer, text) live_login",
      "2; 3079 9 EXTENSION - citext ",
      "7; 2605 9 CAST - CAST (integer AS public.e) ",
      "7; 826 9 DEFAULT ACL public DEFAULT PRIVILEGES FOR TABLES postgres",
      "7; 0 9 TABLE DATA public staff other",
      "7; 0 0 SEQUENCE SET public staff_seq other",
      "7; 3256 9 POLICY public staff staff may read other",
      "7; 2606 9 FK CONSTRAINT public staff staff_fkey other",
    ].join("\n"),
  });
  assert.equal(other.code, 0, other.stdout);
  const unknown = rehearse({ FAKE_DATABASE_LINE: "" });
  assert.equal(unknown.code, 1);
  assert.ok(unknown.stdout.includes("does not name one database owner"));
});

test("a rehearsal refuses a list from which an owner cannot be read", () => {
  const refused = (run, reason) => {
    assert.equal(run.code, 1);
    assert.ok(run.stdout.includes(reason), run.stdout);
    assert.ok(!run.stdout.includes("hunter2"));
    assert.ok(!run.argv.some((a) => a.includes("createdb")));
    assert.ok(removedDatabase(run) && removedNetwork(run));
  };
  for (const line of [
    // The list has no quotes: these owners are "other " and "other live_login".
    "7; 1259 9 TABLE public hunter2 other ",
    "7; 1259 9 TABLE public hunter2 other live_login",
    "7; 1255 9 FUNCTION public hunter2(integer, text) other live_login",
    "7; 1255 9 FUNCTION public hunter2(integer) other) live_login",
    "7; 2615 9 SCHEMA - hunter2 other live_login",
    // An owner that is not a plain name, or none.
    "7; 1259 9 TABLE public hunter2 oth-er",
    "7; 1259 9 TABLE public hunter2 ",
    // Kinds that the check does not know, and what only looks like one without an owner.
    "7; 9999 9 SOMETHING NEW public hunter2 live_login",
    "7; 0 9 SOMETHING NEW public hunter2 live_login",
    "7; 1259 9 TABLE DATA public hunter2 other",
    "7; 0 9 TABLE public hunter2 other",
    "7; 3079 9 EXTENSION - hunter2 other ",
    "7; 1259 9 TABLE public hunter2\u2028x other",
    "hunter2",
  ]) {
    refused(
      rehearse({ FAKE_OWNERS: line }),
      "the owner cannot be read from 1 lines of the dump's list"
    );
  }
  for (const owner of ["other ", "other live_login", "oth-er", ""]) {
    refused(
      rehearse({ FAKE_DATABASE_LINE: `9; 1262 5 DATABASE - some_db ${owner}` }),
      "does not name one database owner"
    );
  }
});

test("the rehearsal has the settings of the prestart service, and no others", () => {
  const deploy = readFileSync("infra/docker/docker-compose.deploy.yml", "utf8");
  const [, service] = deploy.match(PRESTART_SETTINGS);
  const live = new Map(
    [...service.matchAll(SETTING_LINE)].map(([, name, value]) => [name, value])
  );
  const run = rehearse();
  const given = valuesOf(rehearsalStart(run), "-e").map((x) => x.split("="));
  assert.deepEqual(given.map(([name]) => name).sort(), [...live.keys()].sort());
  for (const [name, value] of given) {
    // These have no value of their own on the closed copy: what a deploy uses by default.
    if (LIKE_LIVE.includes(name)) {
      assert.equal(live.get(name), `\${${name}:-${value}}`);
    }
  }
});

test("an ordinary drill restores everything as the administrator", () => {
  const run = drillRun({});
  assert.ok(!run.argv.some((a) => a.includes("--list")));
  assert.ok(run.argv.some((a) => a.includes("pg_restore")));
  for (const a of run.argv) {
    if (a.includes("createdb"))
      assert.deepEqual(valuesOf(a, "-O"), ["postgres"]);
    if (a.includes("pg_restore"))
      assert.deepEqual(valuesOf(a, "-U"), ["postgres"]);
  }
});

test("a rehearsal needs an image by digest and the newest production backup", () => {
  const digest = "--rehearse-image needs an image by sha256 digest";
  const newest =
    "--rehearse-image needs production and --pick newest without --api-check";
  const limit = "--max-revision-seconds must be a positive whole number";
  for (const [message, flags, environment = "production"] of [
    [digest, ["--rehearse-image", "ghcr.io/x/y:latest"]],
    [digest, ["--rehearse-image", NEXT_IMAGE.slice(0, -1)]],
    [digest, ["--rehearse-image", NEXT_IMAGE.toUpperCase()]],
    [newest, [...REHEARSE, ...API]],
    [newest, [...REHEARSE, "--pick", "oldest"]],
    [newest, REHEARSE, "staging"],
    [limit, [...REHEARSE, "--max-revision-seconds", "0"]],
    [limit, [...REHEARSE, "--max-revision-seconds", "-1"]],
    [
      "argument --max-revision-seconds: invalid int value: '1.2'",
      [...REHEARSE, "--max-revision-seconds", "1.2"],
    ],
    [
      "--rehearse-image chooses the PostgreSQL image itself",
      [...REHEARSE, "--image", "postgres:18"],
    ],
  ]) {
    const run = drillRun({ flags, environment });
    assert.equal(run.code, 2, run.stderr);
    assert.ok(run.stderr.includes(`error: ${message}`), run.stderr);
    assert.deepEqual(run.argv, []);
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

// The 15th-of-the-month schedule picks oldest; everything else falls back to newest.
const DRILL_PICK =
  /DRILL_PICK: \$\{\{ github\.event\.schedule == '30 5 15 \* \*' && 'oldest' \|\| inputs\.pick \|\| 'newest' \}\}/u;
const CRON = /- cron: "([^"]+)"/gu;

test("the workflow schedules an oldest-set drill and keeps newest as the default", () => {
  const workflow = readFileSync(".github/workflows/restore-drill.yml", "utf8");
  const crons = [...workflow.matchAll(CRON)].map((m) => m[1]);
  if (JSON.stringify(crons) !== JSON.stringify(["30 5 1 * *", "30 5 15 * *"])) {
    fail(`unexpected schedules ${crons}`);
  }
  // The pick keys on the second schedule's exact string; anything else is newest.
  if (!DRILL_PICK.test(workflow)) {
    fail("the pick expression changed");
  }
  if (!workflow.includes('--pick "$DRILL_PICK"')) {
    fail("the pick is not passed to the drill");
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

test("an image outside the pinned allowlist is refused before any docker command", () => {
  const work = mkdtempSync(join(tmpdir(), "drill-image-"));
  try {
    const bin = join(work, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh\necho ran >> "${join(work, "docker.log")}"\n`
    );
    chmodSync(join(bin, "docker"), 0o755);
    for (const image of [
      "postgres:18",
      "evil/postgres:18",
      `postgres:18@sha256:${"0".repeat(64)}`,
      "postgres:18 --privileged",
    ]) {
      const run = spawnSync(
        "python3",
        [
          "scripts/production/restore-drill.py",
          "production",
          "--heads",
          "x",
          "--image",
          image,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        }
      );
      if (run.status === 0 || !run.stderr.includes("--image")) {
        fail(`accepted ${image}`);
      }
    }
    if (existsSync(join(work, "docker.log"))) {
      fail("docker ran for a refused image");
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// Encrypted off-site backups (#2356).
const AGE_HEADER = "age-encryption.org/v1\n-> X25519 ZmFrZS1lcGhlbWVyYWw\nbody";

test("encrypted backups: the age header is checked and nothing is restored without the key", () => {
  const populate = (root) =>
    writeDay(root, 0, DATABASES, { suffix: ".age", content: AGE_HEADER });
  const run = drillRun({ populate, key: false });
  if (run.code !== 0) {
    fail(run.stdout + run.stderr);
  }
  if (
    JSON.stringify(run.result.backup.encrypted_only) !==
    JSON.stringify(DATABASES)
  ) {
    fail(JSON.stringify(run.result.backup));
  }
  if (
    !(
      run.stdout.includes("Encrypted, not restored") &&
      run.stdout.includes("ENCRYPTED, NOT RESTORED")
    )
  ) {
    fail("summary must say the restore was not exercised");
  }
  if (run.argv.some((a) => a[0] === "run")) {
    fail("no throwaway database may start when nothing can be restored");
  }
});

test("a plaintext dump stored under a .age name fails the drill", () => {
  const populate = (root) =>
    writeDay(root, 0, DATABASES, { suffix: ".age", content: "PGDMP plain" });
  const run = drillRun({ populate });
  if (run.code === 0 || !run.stdout.includes("not an age file")) {
    fail(run.stdout + run.stderr);
  }
});

test("the encrypted daily names count as fresh dumps for discovery", () => {
  python(`
keys = ["production/2026/01/01/app_prod_20260101_000000.dump.age"]
assert drill.parse_daily_key(keys[0])[0] == "app_prod"
assert drill.parse_daily_key("production/2026/01/01/app_prod_20260101_000000.dump.age.partial") is None
assert drill.parse_daily_key("production/2026/01/01/app_prod_20260101_000000.dump")[0] == "app_prod"
`);
});

test("with the owner's key file the drill decrypts and restores", () => {
  const run = drillRun();
  if (run.code !== 0 || run.result.backup.encrypted_only) {
    fail(run.stdout + run.stderr);
  }
  if (!run.argv.some((a) => a[0] === "run")) {
    fail("decrypted dumps must be restored");
  }
  if (run.stdout.includes("ENCRYPTED, NOT RESTORED")) {
    fail("a restored set must not carry the not-restored headline");
  }
});
