import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  DATABASES,
  DAY_MS,
  daysSince,
  drillRun,
  fail,
  HEADS,
  HOUR,
  PLAIN,
  python,
  removedDatabase,
  SEALED,
  writeCore,
  writeDay,
} from "./restore-drill-kit.mjs";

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
