// Point-in-time recovery (#2195, docs/operations/pitr.md): the scripts the db
// container runs, the image definition and the compose overlay. Only
// infra/postgres/pitr/pitr-drill.sh uses a real database and store, and it is
// manual; this runs in CI with no Docker and no network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoFile = (path) =>
  fileURLToPath(new URL(`../../${path}`, import.meta.url));
const SCRIPTS = [
  "walg-archive.sh",
  "pitr-env.sh",
  "pitr-health.sh",
  "pitr-base-backup.sh",
  "pitr-fetch.sh",
];
const CONTAINER_DIR = "/opt/grenmet/pitr/";
const RECORD = "/var/lib/postgresql/pitr-already-archived";
const BASE_RESULT = "/var/lib/postgresql/pitr-base-backup";

const SEGMENT = "000000010000000000000007";
const SYSTEM_ID = "7012345678901234567";
const BASE_PREFIX = "s3://bucket/test/pitr";
const HOUR_MS = 3_600_000;
// When PostgreSQL finished writing the segment under test.
const WRITTEN_MS = Date.UTC(2026, 11, 21, 10, 0, 0);

// Stand-ins for the three programs that need a database or an object store.
// Each answers from STUB_* variables; wal-g also records how it was called. Its wal-push
// fails with background uploads on: WAL-G then skips segments it marked as uploaded.
const STUBS = {
  "wal-g": `#!/bin/sh
printf '%s|%s\\n' "$*" "\${WALG_S3_PREFIX:-}" >>"$STUB_LOG"
case "$*" in
  "wal-push "*) [ "\${TOTAL_BG_UPLOADED_LIMIT:-}" = 0 ] || exit 65; exit "\${STUB_PUSH_EXIT:-0}" ;;
  "wal-verify integrity")
    # Lost once more segments are missing than still wait on this server.
    [ "$WALG_INTEGRITY_MAX_DELAYED_WALS" = "\${STUB_WAITING:-0}" ] || exit 64
    [ -z "\${STUB_INTEGRITY:-}" ] || printf '[wal-verify] integrity check status: %s\n%s\n' "$STUB_INTEGRITY" "\${STUB_RANGES:-}"
    exit 0 ;;
  "st stat "*) [ "$3" = "\${STUB_OBJECT:-}" ] || exit 1; printf '%s' "$STUB_STAT"; exit 0 ;;
  "backup-list --json")
    # A finished backup-push adds one.
    if grep -q "^backup-push " "$STUB_LOG"; then printf '%s' "\${STUB_BACKUPS_AFTER:-}"; exit 0; fi
    printf '%s' "\${STUB_BACKUPS:-}"; exit "\${STUB_BACKUPS_EXIT:-0}" ;;
  # Keeps what the health check would read while the backup runs.
  "backup-push $PGDATA --verify")
    cp base-result during-push
    # No second one can start meanwhile.
    ! flock -n base-result.lock true || exit 66
    # A wait for the archive has no end by default, and no signal but KILL ends it.
    [ "\${WALG_STOP_BACKUP_TIMEOUT:-}" = 5m ] || exit 65
    [ -z "\${STUB_BASE_STUCK:-}" ] || { trap "" TERM; /usr/bin/sleep 8; }
    printf '%s\n' "\${STUB_BASE_SAYS-INFO: 2026/12/22 Wrote backup with name $STUB_NEW}"
    exit "\${STUB_BASE_EXIT:-0}" ;;
  "st cat basebackups_005/$STUB_NEW/files_metadata.json") printf '%s' "\${STUB_FILES:-}"; exit 0 ;;
  "delete before "*) exit "\${STUB_DELETE_EXIT:-0}" ;;
  # A base backup's folder, for a restore. The times are read as UTC.
  "st ls basebackups_005/")
    [ "\${TZ:-}" = UTC ] || exit 66
    [ -z "\${STUB_LS_STUCK:-}" ] || exec /usr/bin/sleep 8
    # After the download, the first of these questions can stay without an answer.
    asked=$(sed '1,/^backup-fetch /d' "$STUB_LOG" | grep -c '^st ls basebackups_005/|')
    [ "$asked" = 0 ] || [ "$asked" -gt "\${STUB_DOWN_AFTER:-0}" ] || exit 1
    printf '%s' "$STUB_MARKERS"; exit "\${STUB_LS_EXIT:-0}" ;;
  "st ls -r basebackups_005/$STUB_NEW/")
    [ "\${TZ:-}" = UTC ] || exit 66
    if grep -q "^backup-fetch " "$STUB_LOG"; then printf '%s' "\${STUB_FOLDER_AFTER:-$STUB_FOLDER}"; exit 0; fi
    printf '%s' "$STUB_FOLDER"; exit 0 ;;
  "st cat basebackups_005/\${STUB_NEW}_backup_stop_sentinel.json") printf '%s' "$STUB_MARKER"; exit 0 ;;
  # An older one, whose folder is asked about before anything is removed.
  "st ls -r basebackups_005/base_"*) [ "\${TZ:-}" = UTC ] || exit 66; printf '%s' "\${STUB_OLD_FOLDER:-}"; exit 0 ;;
  "st cat basebackups_005/base_"*"/files_metadata.json") printf '%s' "$STUB_FILES"; exit 0 ;;
  "st cat basebackups_005/base_"*"_backup_stop_sentinel.json") printf '%s' "$STUB_MARKER"; exit 0 ;;
  "backup-fetch "*" $STUB_NEW")
    echo 18 >"$2/PG_VERSION"
    [ -n "\${STUB_NO_CONF:-}" ] || printf '%b\n' "# include = 'x'" "\${STUB_CONF:-port = 5432}" >"$2/postgresql.conf"
    printf '%s\n' "\${STUB_AUTO_CONF:-}" >"$2/postgresql.auto.conf"
    exit "\${STUB_FETCH_EXIT:-0}" ;;
esac
exit 64
`,
  // No test waits: it only says how long the script would have.
  sleep: `#!/bin/sh
printf 'sleep %s|\\n' "$*" >>"$STUB_LOG"
`,
  perl: `#!/bin/sh
[ -z "\${STUB_PERL_STUCK:-}" ] || exec /usr/bin/sleep 8
exec /usr/bin/perl "$@"
`,
  psql: `#!/bin/sh
[ "\${STUB_PSQL_EXIT:-0}" = 0 ] || exit "$STUB_PSQL_EXIT"
case "$*" in
  *archive_mode*) echo "$STUB_ARCHIVE_MODE" ;;
  *data_checksums*) echo "\${STUB_CHECKSUMS:-on}" ;;
  *pg_stat_archiver*) echo "$STUB_ARCHIVER" ;;
  *pg_ls_waldir*) echo "$STUB_PG_WAL_MB" ;;
  *data_directory*) echo "$PGDATA" ;;
  *pg_database_size*) echo "83 MB" ;;
  *pg_ls_archive_statusdir*.ready*) echo "\${STUB_WAITING:-0}" ;;
  *) exit 64 ;;
esac
`,
  pg_controldata: `#!/bin/sh
[ "$1" = "$PGDATA" ] || exit 64
printf 'pg_control version number:            1800\\n'
printf 'Database system identifier:           %s\\n' "$STUB_SYSTEM_ID"
exit "\${STUB_CONTROLDATA_EXIT:-0}"
`,
  df: `#!/bin/sh
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'
printf '/dev/stub 100 %s %s %s%% /data\\n' "$STUB_USED_PCT" "$((100 - STUB_USED_PCT))" "$STUB_USED_PCT"
`,
};

/** Temporary copies of the real scripts, pointed at each other, plus the stubs. */
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "pitr-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const scripts = join(root, "pitr");
  const data = join(root, "data");
  for (const dir of [bin, scripts, data]) {
    mkdirSync(dir);
  }
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  for (const name of SCRIPTS) {
    const source = repoFile(`infra/postgres/pitr/${name}`);
    const copy = join(scripts, name);
    writeFileSync(
      copy,
      readFileSync(source, "utf8")
        .replaceAll(CONTAINER_DIR, `${scripts}/`)
        .replaceAll(RECORD, join(root, "record"))
        .replaceAll(BASE_RESULT, join(root, "base-result"))
    );
    // Keep the committed mode: these tests run the file by path.
    chmodSync(copy, statSync(source).mode);
  }
  const log = join(root, "wal-g.log");
  writeFileSync(log, "");
  // Not inherited from the caller, so no real setting can change a result.
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    PGDATA: data,
    PITR_WALG_S3_PREFIX: BASE_PREFIX,
    PITR_WALG_GENERATION: "g1",
    STUB_LOG: log,
    STUB_SYSTEM_ID: SYSTEM_ID,
  };
  const run = (command, args, overrides) => {
    const merged = { ...env, ...overrides };
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) {
        delete merged[key];
      }
    }
    const result = spawnSync(command, args, {
      cwd: root,
      encoding: "utf8",
      env: merged,
      timeout: 10_000,
    });
    assert.equal(result.error, undefined, `${command} did not run`);
    return result;
  };
  return {
    root,
    scripts,
    record: join(root, "record"),
    baseResult: join(root, "base-result"),
    baseList: join(root, "base-results"),
    baseOldest: join(root, "base-result-oldest"),
    run,
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

// walg-archive.sh: PostgreSQL deletes a segment once this exits 0.

function archive(t, overrides = {}, segment = SEGMENT, prepare = null) {
  const box = sandbox(t);
  prepare?.(box);
  // PostgreSQL runs archive_command in the data directory, with a relative path.
  mkdirSync(join(box.root, "pg_wal"));
  const file = join(box.root, "pg_wal", segment);
  writeFileSync(file, "wal");
  utimesSync(file, WRITTEN_MS / 1000, WRITTEN_MS / 1000);
  const result = box.run(
    join(box.scripts, "walg-archive.sh"),
    [`pg_wal/${segment}`],
    overrides
  );
  return {
    ...result,
    calls: box.calls(),
    record:
      existsSync(box.record) && statSync(box.record).isFile()
        ? readFileSync(box.record, "utf8")
        : null,
  };
}

const STORED = `wal_005/${SEGMENT}.zst`;
const CANNOT_WRITE = /cannot write/u;

/** The one object in the store, uploaded `seconds` after the segment was written, as `wal-g st stat` (v3.0.10) prints it. */
const stored = (seconds = 5, name = STORED, printed = name, version = "") => {
  const [day, time] = new Date(WRITTEN_MS + seconds * 1000)
    .toISOString()
    .replace("Z", "")
    .split("T");
  return {
    STUB_OBJECT: name,
    STUB_STAT: `type size     last modified                          name\nobj  16777247 ${day} ${time}29498 +0000 UTC ${printed} ${version} \n`,
  };
};

const pushed = (calls) => calls.filter((call) => call.startsWith("wal-push "));

test("archive: a successful push exits 0 and sends that segment to this cluster's prefix", (t) => {
  const result = archive(t);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(pushed(result.calls), [
    `wal-push pg_wal/${SEGMENT}|${BASE_PREFIX}/g1/${SYSTEM_ID}`,
  ]);
});

const SAME_SEGMENT = {
  "its upload succeeded but the answer was lost": 5,
  "the store's clock is slightly behind": -30,
};

for (const [label, seconds] of Object.entries(SAME_SEGMENT)) {
  test(`archive: a refused push counts as archived when ${label}`, (t) => {
    const result = archive(t, { STUB_PUSH_EXIT: "1", ...stored(seconds) });
    assert.equal(result.status, 0, result.stderr);
  });
}

const RECORDED = new RegExp(
  `^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ ${SEGMENT}$`,
  "u"
);
const REFUSED_PUSH = { STUB_PUSH_EXIT: "1" };

test("archive: only a refused push that counts as archived is recorded, one line each", (t) => {
  const first = "2026-12-20T00:00:00Z 000000010000000000000001\n";
  const result = archive(t, { ...REFUSED_PUSH, ...stored() }, SEGMENT, (box) =>
    writeFileSync(box.record, first)
  );
  assert.equal(result.status, 0, result.stderr);
  const lines = result.record.trimEnd().split("\n");
  assert.equal(`${lines[0]}\n`, first);
  assert.equal(lines.length, 2);
  assert.match(lines[1], RECORDED);

  assert.equal(archive(t).record, null);
  assert.equal(archive(t, REFUSED_PUSH).record, null);
  assert.equal(archive(t, { ...REFUSED_PUSH, ...stored(-3600) }).record, null);
});

test("archive: a record that cannot be written changes no answer", (t) => {
  const result = archive(t, { ...REFUSED_PUSH, ...stored() }, SEGMENT, (box) =>
    mkdirSync(box.record)
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, CANNOT_WRITE);
});

test("archive: a store that also returns a version id is read the same way", (t) => {
  // WAL-G prints the id after the name. Refusing it would fail every retry until the disk fills.
  const version = "7e6d8c0f2b1a4d3e9c5f";
  for (const [seconds, status] of [
    [5, 0],
    [-3600, 1],
  ]) {
    const result = archive(t, {
      STUB_PUSH_EXIT: "1",
      ...stored(seconds, STORED, STORED, version),
    });
    assert.equal(result.status, status, result.stderr);
  }
});

const NEW_GENERATION = /PITR_WALG_GENERATION/u;

for (const seconds of [-120, -3600]) {
  test(`archive: an object ${-seconds} s older than the segment is another history, not this segment`, (t) => {
    // A server put back from a snapshot writes the same segment names again. Calling the
    // old object "archived" would let PostgreSQL delete WAL that is stored nowhere.
    const result = archive(t, { STUB_PUSH_EXIT: "1", ...stored(seconds) });
    assert.notEqual(result.status, 0, result.stderr);
    assert.match(result.stderr, NEW_GENERATION);
  });
}

const NOT_THE_SEGMENT = {
  "nothing is stored": undefined,
  "another segment is stored": "wal_005/000000010000000000000008.zst",
  "only the .partial object is stored": `wal_005/${SEGMENT}.partial.zst`,
  "only a .backup object is stored": `wal_005/${SEGMENT}.00000028.backup.zst`,
  "only a .tmp object is stored": `wal_005/${SEGMENT}.zst.tmp`,
  "a longer name merely contains it": `wal_005/x${SEGMENT}.zst`,
  "it is stored in another folder": `${SEGMENT}.zst`,
  "it is stored without the compression suffix": `wal_005/${SEGMENT}`,
};

for (const [label, name] of Object.entries(NOT_THE_SEGMENT)) {
  test(`archive: a failed push stays failed when ${label}`, (t) => {
    const result = archive(t, {
      STUB_PUSH_EXIT: "1",
      ...(name && stored(5, name)),
    });
    assert.notEqual(result.status, 0, result.stderr);
  });
}

const UNREADABLE = {
  "another object's name only ends in this one": stored(
    5,
    STORED,
    `0 2099-01-01 00:00:00 +0000 UTC ${STORED}`
  ),
  "the answer names another object": stored(5, STORED, "wal_005/other.zst"),
  "the time cannot be read": {
    STUB_OBJECT: STORED,
    STUB_STAT: `obj 16777247 no time at all ${STORED}\n`,
  },
  "the answer is empty": { STUB_OBJECT: STORED, STUB_STAT: "" },
};

for (const [label, answer] of Object.entries(UNREADABLE)) {
  test(`archive: a failed push stays failed when ${label}`, (t) => {
    const result = archive(t, { STUB_PUSH_EXIT: "1", ...answer });
    assert.notEqual(result.status, 0, result.stderr);
  });
}

test("archive: a .partial segment is not covered by the complete segment's object", (t) => {
  const result = archive(
    t,
    { STUB_PUSH_EXIT: "1", ...stored() },
    `${SEGMENT}.partial`
  );
  assert.notEqual(result.status, 0, result.stderr);
});

const BROKEN_ENVIRONMENT = {
  "the generation is bad": { PITR_WALG_GENERATION: "g1a" },
  "the system identifier is unreadable": { STUB_SYSTEM_ID: "" },
  "pg_controldata fails": {
    STUB_SYSTEM_ID: "",
    STUB_CONTROLDATA_EXIT: "1",
  },
};

for (const [label, overrides] of Object.entries(BROKEN_ENVIRONMENT)) {
  test(`archive: fails without pushing when ${label}`, (t) => {
    // The stored object would satisfy the fallback: the script must not get that far.
    const result = archive(t, { ...overrides, ...stored() });
    assert.notEqual(result.status, 0, result.stderr);
    assert.deepEqual(pushed(result.calls), []);
  });
}

// pitr-env.sh: the prefix keeps one cluster's archive apart from another's.

function prefix(t, overrides) {
  const box = sandbox(t);
  // Sourced, as its callers do; the line is printed only if sourcing succeeded.
  return box.run(
    "/bin/sh",
    [
      "-c",
      '. "$1" || exit 1; sh -c \'printf %s "$WALG_S3_PREFIX"\'',
      "sh",
      join(box.scripts, "pitr-env.sh"),
    ],
    overrides
  );
}

for (const generation of ["g1", "g27"]) {
  test(`env: generation ${generation} exports <prefix>/<generation>/<system identifier>`, (t) => {
    const result = prefix(t, { PITR_WALG_GENERATION: generation });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${BASE_PREFIX}/${generation}/${SYSTEM_ID}`);
  });
}

const REFUSED = {
  "a missing generation": { PITR_WALG_GENERATION: undefined },
  "an empty generation": { PITR_WALG_GENERATION: "" },
  "generation 1": { PITR_WALG_GENERATION: "1" },
  "generation g": { PITR_WALG_GENERATION: "g" },
  "generation g1a": { PITR_WALG_GENERATION: "g1a" },
  "generation G1": { PITR_WALG_GENERATION: "G1" },
  "a generation with a path": { PITR_WALG_GENERATION: "g1/../g2" },
  "a non-numeric identifier": { STUB_SYSTEM_ID: "not-a-number" },
  "a partly numeric identifier": { STUB_SYSTEM_ID: "701234x" },
  "no identifier": { STUB_SYSTEM_ID: "" },
  "no base prefix": { PITR_WALG_S3_PREFIX: undefined },
  "no PGDATA": { PGDATA: undefined },
};

for (const [label, overrides] of Object.entries(REFUSED)) {
  test(`env: refuses ${label}`, (t) => {
    const result = prefix(t, overrides);
    assert.notEqual(result.status, 0, `accepted as ${result.stdout}`);
    assert.equal(result.stdout, "");
  });
}

// pitr-health.sh. The SQL itself needs a real server (the drill); these check
// what the script does with each answer.

const hoursAgo = (hours) =>
  new Date(Date.now() - hours * HOUR_MS).toISOString();

/** The name of the base backup that was made `hours` ago: names go up with the log. */
const baseName = (hours) => `base_${String(999_999 - hours).padStart(24, "0")}`;

/** The same time as `date` on the server writes it. */
const MILLISECONDS = /\.\d+/u;
const onList = (time) => time.replace(MILLISECONDS, "");

/** `wal-g backup-list --json`: one line, oldest backup first. */
const backups = (...ages) =>
  JSON.stringify(
    ages.map((hours) => ({
      backup_name: baseName(hours),
      time: hoursAgo(hours),
      wal_file_name: SEGMENT,
    }))
  );

/** What pitr-base-backup.sh leaves when it made the newest backup in the bucket. */
const ownResult = (listing) => {
  const last = listing ? JSON.parse(listing).at(-1) : undefined;
  return last ? `done ${last.time} ${last.backup_name}\n` : null;
};

/** This server's own list: every base backup in the listing, made and checked. */
const ownList = (listing, states = ["made", "good"]) =>
  (listing ? JSON.parse(listing) : [])
    .flatMap(({ backup_name: name, time }) =>
      states.map((state) => `${onList(time)} ${name} ${state}\n`)
    )
    .join("");

/** What this server remembers: the oldest one that has to be in the bucket. */
const oldestIs = (name, generation = "g1") =>
  `${name} ${generation}/${SYSTEM_ID}\n`;
const ownOldest = (listing) => {
  const [first] = listing ? JSON.parse(listing) : [];
  return first ? oldestIs(first.backup_name) : null;
};

function health(
  t,
  overrides = {},
  record = null,
  result = ownResult(overrides.STUB_BACKUPS ?? backups(900, 24)),
  list = ownList(overrides.STUB_BACKUPS ?? backups(900, 24)),
  oldest = ownOldest(overrides.STUB_BACKUPS ?? backups(900, 24))
) {
  const box = sandbox(t);
  if (oldest !== null) writeFileSync(box.baseOldest, oldest);
  if (list !== null) writeFileSync(box.baseList, list);
  if (record !== null) writeFileSync(box.record, record);
  if (result !== null) writeFileSync(box.baseResult, result);
  return box.run(join(box.scripts, "pitr-health.sh"), [], {
    STUB_ARCHIVE_MODE: "on",
    STUB_ARCHIVER: "60|0",
    STUB_PG_WAL_MB: "128.0000000000000000",
    STUB_USED_PCT: "40",
    STUB_INTEGRITY: "OK",
    // An old backup before a fresh one: only the newest may count.
    STUB_BACKUPS: backups(900, 24),
    ...overrides,
  });
}

const UNHEALTHY = /PITR UNHEALTHY/u;
const HEALTHY = {
  "everything in order": {},
  "the newest segments still waiting to be stored": {
    STUB_INTEGRITY: "WARNING",
    STUB_RANGES: "| 1 | 0007 | 0008 | 2 | MISSING_UPLOADING |",
    STUB_WAITING: "12",
  },
  "every value at its limit": {
    STUB_ARCHIVER: "900|0",
    STUB_PG_WAL_MB: "2048",
    STUB_USED_PCT: "80",
    STUB_BACKUPS: backups(192),
  },
};

for (const [label, overrides] of Object.entries(HEALTHY)) {
  test(`health: exits 0 with ${label}`, (t) => {
    const result = health(t, overrides);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, UNHEALTHY);
  });
}

// Each case changes one thing from the healthy state and must be reported once,
// so a check that stops working cannot hide behind another one.
const PROBLEMS = {
  "archive_mode is off": { STUB_ARCHIVE_MODE: "off" },
  "the last archive attempt failed": { STUB_ARCHIVER: "60|1" },
  "the newest archived WAL is stale": { STUB_ARCHIVER: "901|0" },
  "no WAL age is known": { STUB_ARCHIVER: "-1|0" },
  "pg_wal is over the limit": { STUB_PG_WAL_MB: "2049" },
  "the data volume is nearly full": { STUB_USED_PCT: "81" },
  "there is no base backup": { STUB_BACKUPS: "[]" },
  "the backup listing fails": { STUB_BACKUPS: "", STUB_BACKUPS_EXIT: "1" },
  "the newest base backup is too old": { STUB_BACKUPS: backups(900, 194) },
  "WAL is missing from the archive": { STUB_INTEGRITY: "FAILURE" },
  "WAL-G only warns about a lost range": {
    STUB_INTEGRITY: "WARNING",
    STUB_RANGES: "| 1 | 0001 | 0004 | 4 | MISSING_LOST |",
  },
  "the archive cannot be verified": { STUB_INTEGRITY: "" },
};

for (const [label, overrides] of Object.entries(PROBLEMS)) {
  test(`health: exits non-zero when ${label}`, (t) => {
    const result = health(t, overrides);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    const reported = result.stdout.split("\n").filter((l) => UNHEALTHY.test(l));
    assert.equal(reported.length, 1, result.stdout + result.stderr);
  });
}

const BASE_RESULTS = {
  "a base backup is running": [
    `started ${hoursAgo(0.9)} now\n`,
    null,
    "PITR in progress",
  ],
  "the last base backup was cut off": [
    `started ${hoursAgo(1.1)} now\n`,
    "did not finish",
  ],
  "the last base backup failed": [
    `failed ${hoursAgo(1)} push\n`,
    "the last base backup failed",
  ],
  "the newest base backup is not the last one made here": [
    `done ${hoursAgo(24)} ${baseName(900)}\n`,
    "not the last one this server made",
  ],
  "the bucket shows an old base backup as new": [
    `done ${hoursAgo(194)} ${baseName(24)}\n`,
    "this server made its last base backup 194h ago",
  ],
  "the result has no readable time": [
    `done soon ${baseName(24)}\n`,
    "h ago (limit",
  ],
  "a finished base backup is dated ahead": [
    `done ${hoursAgo(-1)} ${baseName(24)}\n`,
    "dated in the future",
  ],
  "a running base backup is dated ahead": [
    `started ${hoursAgo(-1)} now\n`,
    "dated in the future",
  ],
  "no base backup was ever recorded": [null, "no record of a base backup"],
  "the result is empty": ["", "no record of a base backup"],
  "the result is something else": ["hunter2\n", "no record of a base backup"],
};

for (const [label, [result, expected, passes]] of Object.entries(
  BASE_RESULTS
)) {
  test(`health: ${expected ? "reports" : "accepts"} that ${label}`, (t) => {
    const { status, stdout, stderr } = health(t, {}, null, result);
    const reported = stdout.split("\n").filter((l) => UNHEALTHY.test(l));
    assert.equal(reported.length, expected ? 1 : 0, stdout + stderr);
    assert.equal(status === 0, !expected, stdout + stderr);
    assert.ok(stdout.includes(expected ?? passes ?? "PITR healthy"), stdout);
    // A deploy prints these lines in its public log.
    assert.equal(stdout.includes("hunter2"), false);
  });
}

// Names that somebody else could put into the bucket.
const FOREIGN = [
  baseName(12),
  "--help",
  "2099-01-01T00:00:00Z",
  "hunter2 b c",
  "a{b",
];
const withForeign = (listing, name, hours) =>
  JSON.stringify([
    ...JSON.parse(listing),
    { backup_name: name, time: hoursAgo(hours), wal_file_name: SEGMENT },
  ]);

test("health: reports a base backup that this server did not make", (t) => {
  const listing = backups(900, 24);
  // The last one starts with the name of one of this server's own.
  for (const name of [...FOREIGN, `${baseName(24)} x`]) {
    for (const hours of [2000, 12]) {
      const { status, stdout } = health(
        t,
        { STUB_BACKUPS: withForeign(listing, name, hours) },
        null,
        ownResult(listing),
        ownList(listing)
      );
      assert.notEqual(status, 0, name);
      const said = stdout.split("\n").filter((l) => UNHEALTHY.test(l));
      assert.deepEqual(said, [
        "PITR UNHEALTHY: the bucket lists 1 base backups that this server did not make",
      ]);
    }
  }
  const lost = health(t, {}, null, undefined, null);
  assert.ok(lost.stdout.includes("lists 2 base backups that"), lost.stdout);
});

const problems = ({ stdout }) =>
  stdout.split("\n").filter((line) => UNHEALTHY.test(line));

const NEWEST_REFUSED =
  "PITR UNHEALTHY: the newest base backup is not marked good on this server's list: take a new one";
const OLDEST_REFUSED =
  "PITR UNHEALTHY: the oldest base backup that has to stay is not marked good on this server's list: a restore refuses it";
/** The list of `backups(900, 24)` with the states of the older and of the newest one. */
const eachOne = (older, newest) => {
  const [first, second] = backups(900, 24).slice(1, -1).split("},");
  return ownList(`[${first}}]`, older) + ownList(`[${second}]`, newest);
};

test("health: reports a newest base backup that is not good on the list", (t) => {
  const listing = backups(900, 24);
  for (const [list, expected] of [
    // The list was lost, and the runbook's steps wrote every name on a new one.
    [ownList(listing, ["made"]), [NEWEST_REFUSED, OLDEST_REFUSED]],
    // Only the older one is good.
    [eachOne(["made", "good"], ["made"]), [NEWEST_REFUSED]],
    // A name that only ends like it.
    [
      `${eachOne(["made", "good"], ["made"])}${onList(hoursAgo(1))} ${baseName(24)} goods\n`,
      [NEWEST_REFUSED],
    ],
  ]) {
    const checked = health(t, {}, null, undefined, list);
    assert.notEqual(checked.status, 0);
    assert.deepEqual(problems(checked), expected, list);
  }
  // While a new one is made it can be on the list already, and is not good yet.
  const running = `started ${hoursAgo(0.1)} now\n`;
  const during = eachOne(["made", "good"], ["made"]);
  const checked = health(t, {}, null, running, during);
  assert.equal(checked.status, 0, checked.stdout);
});

test("health: reports an oldest base backup that a restore would refuse", (t) => {
  const newest = ["made", "good"];
  const running = `started ${hoursAgo(0.1)} now\n`;
  for (const [result, list] of [
    [undefined, eachOne(["made"], newest)],
    [running, eachOne(["made"], newest)],
    // Lines that a restore cannot read its time from, or that are not good.
    [undefined, `${eachOne(["goods"], newest)}soon ${baseName(900)} good\n`],
  ]) {
    const checked = health(t, {}, null, result, list);
    assert.notEqual(checked.status, 0, checked.stdout);
    assert.deepEqual(problems(checked), [OLDEST_REFUSED], list);
  }
});

test("health: names no base backup while one is not finished", (t) => {
  // Also after a run that was killed before it had checked its backup.
  const running = `started ${hoursAgo(0.9)} now\n`;
  const list = eachOne(["made", "good"], ["made"]);
  const { status, stdout } = health(t, {}, null, running, list);
  assert.equal(status, 0, stdout);
  assert.ok(stdout.startsWith("PITR in progress: "), stdout);
  assert.equal(stdout.includes("PITR healthy"), false, stdout);
  assert.equal(stdout.includes("newest base backup"), false, stdout);
});

test("health: reports that the oldest base backup that has to exist is gone", (t) => {
  const gone = [
    "PITR UNHEALTHY: the oldest base backup that has to be in the bucket is not there: a restore cannot go back as far as it should",
  ];
  const done = undefined;
  const running = `started ${hoursAgo(0.1)} now\n`;
  for (const [result, oldest, expected] of [
    [done, oldestIs(baseName(950)), gone],
    [running, oldestIs(baseName(950)), gone],
    [done, oldestIs(baseName(24)), []],
    // Every finished run leaves one, so without it nobody knows.
    [done, null, gone],
    [done, "", gone],
    [done, "hunter2\n", gone],
    [done, oldestIs(baseName(900), "g0"), gone],
    // The first run is still going on, here or in this generation.
    [running, null, []],
    [running, oldestIs(baseName(950), "g0"), []],
  ]) {
    const checked = health(t, {}, null, result, done, oldest);
    assert.deepEqual(problems(checked), expected, oldest);
    assert.equal(checked.status === 0, expected.length === 0, oldest);
  }
});

// pitr-base-backup.sh: what it asks WAL-G to do, and the result it leaves for the health check.

const DAY = 24;
const NEW = `base_${"F".repeat(24)}`;
/** The same listing after one more backup: the old ones keep their times. */
const withNew = (listing, hours = 0) =>
  JSON.stringify([
    ...JSON.parse(listing),
    { backup_name: NEW, time: hoursAgo(hours), wal_file_name: SEGMENT },
  ]);
// What the bucket answers about the new one's folder.
const PARTS = "tar_partitions/";
const FILE_LIST = "files_metadata.json";
// For these two sizes a listing gets the real ones, because the script reads the files.
const RECORD_SIZE = 229_437;
const MARKER_SIZE = 503;
const FOLDER = {
  [FILE_LIST]: [RECORD_SIZE, "13:22:07.4"],
  "metadata.json": [374, "13:22:07.31"],
  [`${PARTS}backup_label.tar.zst`]: [434, "13:22:07"],
  [`${PARTS}part_001.tar.zst`]: [5_629_718, "13:22:06"],
  [`${PARTS}pg_control.tar.zst`]: [439, "13:22:06.9"],
};
const FINISHED = [MARKER_SIZE, "13:22:07.45"];
const markerName = (name) => `${name}_backup_stop_sentinel.json`;
const MARKER_NAME = markerName(NEW);
const LISTED = "2026-12-21T13:22:08Z";
const DATA_BYTES = 434 + 5_629_718 + 439;

/** `wal-g st ls`: a header, then one line per file, padded with spaces. */
const listed = (files) =>
  [
    "type size    last modified                 name",
    ...files.map(
      ([name, [size, time]]) =>
        `obj  ${String(size).padEnd(7)} ${time.includes(" ") ? "" : "2026-12-21 "}${time} +0000 UTC ${name}  `
    ),
    "",
  ].join("\n");
const folder = (changes = {}) =>
  listed(Object.entries({ ...FOLDER, ...changes }).filter(([, file]) => file));
const record = (...parts) =>
  JSON.stringify({
    Files: { "/PG_VERSION": {} },
    TarFileSets: Object.fromEntries(parts.map((part) => [part, ["/x"]])),
  });

/** The answers about a base backup whose folder is as the backup left it. */
const AS_LEFT = {
  STUB_NEW: NEW,
  STUB_MARKERS: listed([
    [`base_${"0".repeat(24)}_backup_stop_sentinel.json`, [503, "14:00:00"]],
    [MARKER_NAME, FINISHED],
  ]),
  STUB_FOLDER: folder(),
  STUB_MARKER: `{"ChkpNum":null,"CompressedSize":${DATA_BYTES}}`,
  STUB_FILES: record("part_001.tar.zst", "backup_label.tar.zst"),
};

const LISTINGS = [
  "STUB_MARKERS",
  "STUB_FOLDER",
  "STUB_FOLDER_AFTER",
  "STUB_OLD_FOLDER",
];
const withRealSizes = (env) => {
  const real = (size, content) => (listing) =>
    listing.replaceAll(`obj  ${size} `, `obj  ${Buffer.byteLength(content)} `);
  const record = real(RECORD_SIZE, env.STUB_FILES);
  const marker = real(MARKER_SIZE, env.STUB_MARKER);
  const given = LISTINGS.filter((name) => env[name]);
  return {
    ...env,
    ...Object.fromEntries(
      given.map((name) => [name, record(marker(env[name]))])
    ),
  };
};

/** The finish markers of the listed ones, when the bucket stored them. */
const markersOf = (listing) =>
  listed(
    (listing ? JSON.parse(listing) : []).map(({ backup_name: name, time }) => [
      markerName(name),
      [MARKER_SIZE, time.slice(0, -1).replace("T", " ")],
    ])
  );
/** The folder of an old one, stored before its finish marker. */
const oldFolder = (changes = {}) =>
  listed(
    Object.entries({ ...FOLDER, ...changes })
      .filter(([, file]) => file)
      .map(([name, [size]]) => [name, [size, "2026-01-01 00:00:00"]])
  );

const PUSH_LIMIT = "timeout -k 30 1080 wal-g backup-push";

function baseBackup(
  t,
  {
    args = ["--confirm"],
    ages = [48, 24],
    listing = backups(...ages),
    list = ownList(listing),
    oldest = ownOldest(listing),
    limit,
    prepare,
    ...overrides
  } = {}
) {
  const { STUB_BACKUPS_AFTER: after = withNew(listing) } = overrides;
  const box = sandbox(t);
  if (oldest !== null) writeFileSync(box.baseOldest, oldest);
  if (list !== null) writeFileSync(box.baseList, list);
  prepare?.(box);
  if (limit) {
    const path = join(box.scripts, "pitr-base-backup.sh");
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes(PUSH_LIMIT));
    writeFileSync(path, text.replace(PUSH_LIMIT, limit));
  }
  const { status, stdout, stderr } = box.run(
    join(box.scripts, "pitr-base-backup.sh"),
    args,
    withRealSizes({
      STUB_ARCHIVE_MODE: "on",
      STUB_BACKUPS: listing,
      STUB_BACKUPS_AFTER: after,
      ...AS_LEFT,
      STUB_MARKERS: markersOf(after),
      STUB_OLD_FOLDER: oldFolder(),
      ...overrides,
    })
  );
  const calls = box.calls().map((call) => call.split("|")[0]);
  const left = (name) =>
    existsSync(join(box.root, name))
      ? readFileSync(join(box.root, name), "utf8")
      : null;
  return {
    status,
    said: stdout + stderr,
    pushes: calls.filter((call) => call.startsWith("backup-push ")).length,
    read: calls.filter((call) => call.startsWith("st cat ")).length,
    oldest: left("base-result-oldest"),
    deletes: calls.filter((call) => call.startsWith("delete ")),
    during: left("during-push"),
    result: left("base-result"),
    added: (left("base-results") ?? "").slice((list ?? "").length),
  };
}

const RESULT_STARTED = /^started \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ now\n$/u;
const RESULT_DONE = /^done \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ base_F{24}\n$/u;
const LAST_WORD = /\S+$/u;
const LIST_MADE = /^20\S+Z base_F{24} made\n$/u;
const LIST_MADE_OR_NOTHING = /^(?:20\S+Z base_F{24} made\n)?$/u;
const LIST_GOOD = /^20\S+Z base_F{24} made\n20\S+Z base_F{24} good\n$/u;

test("base backup: takes one, and records its start and its name", (t) => {
  const run = baseBackup(t);
  assert.equal(run.status, 0, run.said);
  assert.equal(run.pushes, 1);
  // Without this a backup that is cut off would leave the result of the one before.
  assert.match(run.during, RESULT_STARTED);
  assert.match(run.result, RESULT_DONE);
  assert.match(run.added, LIST_GOOD);
  assert.deepEqual(run.deletes, []);
  const first = baseBackup(t, { ages: [], list: null });
  assert.equal(first.status, 0, first.said);
  assert.match(first.result, RESULT_DONE);
});

// Every question for the time gives an answer one minute later than the one before.
const LATER = `#!/bin/sh
case "$*" in *-d*) exec /usr/bin/date "$@" ;; esac
echo >>"$STUB_LOG.dates"
exec /usr/bin/date "$1" -d "$(grep -c "" "$STUB_LOG.dates") minutes" "$2"
`;

test("base backup: the time on the list is the one that was compared", (t) => {
  const run = baseBackup(t, {
    prepare: ({ root }) => {
      writeFileSync(join(root, "bin", "date"), LATER);
      chmodSync(join(root, "bin", "date"), 0o755);
    },
  });
  assert.equal(run.status, 0, run.said);
  const [made, good] = run.added.trimEnd().split("\n");
  // A later one could be too late for the check of a restore, which compares the same way.
  assert.equal(good, made.replace(LAST_WORD, "good"));
  // The journal has the line too, in case the list is lost.
  assert.ok(run.said.split("\n").includes(good), run.said);
});

test("base backup: keeps the newest one from before the window, and all later ones", (t) => {
  const old = [50 * DAY, 43 * DAY, 36 * DAY];
  for (const [ages, keep] of [
    [[...old, 7 * DAY], 36 * DAY],
    // Extra ones on one day must not push out what the window needs.
    [[...old, 5, 4, 3, 2, 1], 36 * DAY],
    // After weeks without one, the last old one is still the start of every restore.
    [[60 * DAY], 60 * DAY],
    [[34 * DAY, 7 * DAY], null],
  ]) {
    const run = baseBackup(t, { ages });
    assert.equal(run.status, 0, run.said);
    assert.deepEqual(
      run.deletes,
      keep ? [`delete before ${baseName(keep)} --confirm`] : []
    );
  }
  const shorter = baseBackup(t, { ages: old, KEEP_DAYS: "40" });
  assert.deepEqual(shorter.deletes, [
    `delete before ${baseName(43 * DAY)} --confirm`,
  ]);
});

test("base backup: only a good one of this server can be the one it keeps", (t) => {
  const ages = [50 * DAY, 43 * DAY, 36 * DAY, 7 * DAY];
  const listing = backups(...ages);
  const lines = ownList(listing).split("\n");
  const without = (...unchecked) =>
    lines
      .filter(
        (line) =>
          !(
            line.endsWith("good") &&
            unchecked.some((age) => line.includes(baseName(age)))
          )
      )
      .join("\n");
  for (const [list, keep] of [
    // The newest old one is damaged, or was never checked: the one before it stays.
    [without(36 * DAY), 43 * DAY],
    [without(36 * DAY, 43 * DAY), 50 * DAY],
    // A good one that is no longer in the bucket.
    [`${without()}${hoursAgo(35.5 * DAY)} ${baseName(1)} good\n`, 36 * DAY],
  ]) {
    const run = baseBackup(t, { listing, list });
    assert.equal(run.status, 0, run.said);
    assert.deepEqual(run.deletes, [
      `delete before ${baseName(keep)} --confirm`,
    ]);
  }
  const none = baseBackup(t, { listing, list: without(...ages) });
  assert.ok(none.said.includes("FAILED, step: oldest"), none.said);
  assert.deepEqual(none.deletes, []);
});

const FIRST_WORD = /^\S+/u;

test("base backup: only the bucket's clock says how old one is", (t) => {
  const listing = backups(50 * DAY, 35 * DAY, 7 * DAY);
  // What the list says when this server's clock was wrong while it made one of them.
  const dated = (age, hours) =>
    ownList(listing)
      .split("\n")
      .map((line) =>
        line.includes(baseName(age))
          ? line.replace(FIRST_WORD, onList(hoursAgo(hours)))
          : line
      )
      .join("\n");
  for (const list of [
    ownList(listing),
    // The clock was behind: the fresh one would count as the newest old one.
    dated(7 * DAY, 36 * DAY),
    // The clock was ahead by six minutes: the old one would count as fresh.
    dated(35 * DAY, 35 * DAY - 0.1),
  ]) {
    const run = baseBackup(t, { listing, list });
    assert.equal(run.status, 0, run.said);
    assert.deepEqual(run.deletes, [
      `delete before ${baseName(35 * DAY)} --confirm`,
    ]);
  }
  // The clock is 60 days ahead during the run itself: the bucket stored the new one "60 days
  // ago", and the two others only 20 and 7 days before that. A restore could not compare such
  // a time with the list, so the run fails while someone can still correct the clock.
  const ahead = backups(80 * DAY, 67 * DAY);
  const run = baseBackup(t, {
    listing: ahead,
    STUB_BACKUPS_AFTER: withNew(ahead, 60 * DAY),
    STUB_FOLDER: oldFolder(),
  });
  assert.ok(run.said.includes("FAILED, step: folder"), run.said);
  assert.ok(run.said.includes("long before the server's list says"), run.said);
  assert.match(run.added, LIST_MADE);
  assert.deepEqual(run.deletes, []);
});

test("base backup: never removes the newest good one, whatever the names are", (t) => {
  const ages = [50 * DAY, 43 * DAY, 36 * DAY, 7 * DAY, 0];
  // WAL-G goes by the names. Here they say something else than the bucket's times.
  for (const order of ["01234", "43210", "12340", "40123", "03214"]) {
    const names = [...order].map((n) => `base_${n.repeat(24)}`);
    const all = ages.map((hours, i) => ({
      backup_name: names[i],
      time: hoursAgo(hours),
      wal_file_name: SEGMENT,
    }));
    const run = baseBackup(t, {
      listing: JSON.stringify(all.slice(0, 4)),
      STUB_BACKUPS_AFTER: JSON.stringify(all),
      STUB_NEW: names[4],
    });
    assert.equal(run.status, 0, run.said);
    assert.equal(run.deletes.length, 1, order);
    const [, , before] = run.deletes[0].split(" ");
    const kept = names.filter((name) => name >= before);
    // From the newest one before the window on, all of them stay.
    for (const name of names.slice(2)) {
      assert.ok(kept.includes(name), `${order}: ${run.deletes[0]}`);
    }
  }
});

test("base backup: removes nothing when a restore would refuse the one that it keeps", (t) => {
  const listing = backups(50 * DAY, 43 * DAY, 36 * DAY, 7 * DAY);
  const kept = baseName(36 * DAY);
  const madeBefore = ownList(listing)
    .split("\n")
    .map((line) =>
      line.includes(kept)
        ? line.replace(FIRST_WORD, onList(hoursAgo(60 * DAY)))
        : line
    )
    .join("\n");
  for (const [overrides, said] of [
    // Deleted once the bucket's lock on it had ended.
    [
      { STUB_OLD_FOLDER: oldFolder({ [`${PARTS}part_001.tar.zst`]: null }) },
      "a recorded file is missing",
    ],
    // A copy of one from an older generation: the log since then is not in this one.
    [{ list: madeBefore }, "later than the server's list says"],
  ]) {
    const run = baseBackup(t, { listing, ...overrides });
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.said.includes("FAILED, step: oldest"), run.said);
    assert.ok(run.said.includes(said), run.said);
    assert.ok(run.said.includes(`${kept}: `), run.said);
    assert.ok(run.result.endsWith(" oldest\n"), run.result);
    assert.deepEqual(run.deletes, []);
    // The new one is good all the same.
    assert.match(run.added, LIST_GOOD);
  }
});

test("base backup: remembers the oldest one that has to stay", (t) => {
  const ages = [50 * DAY, 43 * DAY, 36 * DAY, 7 * DAY];
  for (const [overrides, expected] of [
    [{ ages: [], list: null }, NEW],
    // Nothing is old enough to go: the first one still has to be there.
    [{ ages: [48, 24] }, baseName(48)],
    [{ ages: [48, 24], oldest: oldestIs(baseName(48)) }, baseName(48)],
    [{ ages }, baseName(36 * DAY)],
    [{ ages, oldest: oldestIs(baseName(50 * DAY)) }, baseName(36 * DAY)],
    // Known before anything is removed, so a run that is cut off there raises no false alarm.
    [{ ages, STUB_DELETE_EXIT: "1" }, baseName(36 * DAY)],
    // Another generation has its own folder in the bucket.
    [{ ages: [], list: null, oldest: oldestIs(baseName(48), "g0") }, NEW],
  ]) {
    const run = baseBackup(t, overrides);
    assert.equal(run.status === 0, !overrides.STUB_DELETE_EXIT, run.said);
    assert.equal(run.oldest, oldestIs(expected), run.said);
  }
});

test("base backup: fails and removes nothing when the oldest one is gone", (t) => {
  const oldest = oldestIs(baseName(45 * DAY));
  for (const ages of [[50 * DAY, 36 * DAY, 7 * DAY], [7 * DAY]]) {
    const run = baseBackup(t, { ages, oldest });
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.said.includes("FAILED, step: oldest"), run.said);
    assert.ok(run.said.includes(`${baseName(45 * DAY)} is not`), run.said);
    assert.ok(run.result.endsWith(" oldest\n"), run.result);
    assert.deepEqual(run.deletes, []);
    // The new one is good all the same, and the alarm stays until somebody has looked.
    assert.match(run.added, LIST_GOOD);
    assert.equal(run.oldest, oldest);
    const dry = baseBackup(t, { args: [], ages, oldest });
    assert.notEqual(dry.status, 0, dry.said);
    assert.ok(dry.said.includes("FAILED, step: oldest"), dry.said);
    assert.deepEqual(dry.deletes, []);
    assert.equal(dry.result, null);
  }
  // A dry run leaves no record of its own either.
  assert.equal(baseBackup(t, { args: [], ages: [] }).oldest, null);
});

test("base backup: takes none for the oldest by itself when it does not remember one", (t) => {
  const week = backups(48, 24);
  for (const lost of [
    { oldest: null },
    { oldest: "hunter2\n" },
    { oldest: oldestIs(baseName(48), "g0") },
    // Both records were lost, and every name was written on a new list.
    { oldest: null, list: ownList(week, ["made"]) },
    // Older ones are there that the window needs, so the others could go.
    { oldest: null, ages: [50 * DAY, 36 * DAY, 7 * DAY] },
  ]) {
    const run = baseBackup(t, lost);
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.said.includes("FAILED, step: oldest"), run.said);
    assert.ok(run.said.includes("does not remember the oldest"), run.said);
    assert.ok(run.result.endsWith(" oldest\n"), run.result);
    assert.deepEqual(run.deletes, []);
    // The new one is good all the same, and it says so again until somebody names one.
    assert.match(run.added, LIST_GOOD);
    assert.equal(run.oldest, lost.oldest);
    const dry = baseBackup(t, { args: [], ...lost });
    assert.notEqual(dry.status, 0, dry.said);
    assert.ok(dry.said.includes("does not remember the oldest"), dry.said);
  }
});

// Its finish marker is still there, so WAL-G lists the backup as if nothing was missing.
const LOST_FILE = {
  STUB_OLD_FOLDER: oldFolder({ [`${PARTS}part_001.tar.zst`]: null }),
};

test("base backup: compares the files of the oldest one in every run", (t) => {
  const week = [48, 24];
  const old = [50 * DAY, 36 * DAY, 7 * DAY];
  for (const [overrides, name] of [
    [{ ages: old }, baseName(36 * DAY)],
    [{ ages: old, oldest: oldestIs(baseName(50 * DAY)) }, baseName(36 * DAY)],
    // Nothing is old enough to go: the one that is remembered.
    [{ ages: week }, baseName(48)],
    [{ ages: week, oldest: oldestIs(baseName(24)) }, baseName(24)],
  ]) {
    const intact = baseBackup(t, overrides);
    assert.equal(intact.status, 0, intact.said);
    const run = baseBackup(t, { ...overrides, ...LOST_FILE });
    assert.notEqual(run.status, 0, run.said);
    assert.ok(
      run.said.includes(`${name}: a recorded file is missing`),
      run.said
    );
    assert.ok(run.said.includes("FAILED, step: oldest"), run.said);
    assert.deepEqual(run.deletes, []);
    // The new one is good all the same, and what is remembered stays.
    assert.match(run.added, LIST_GOOD);
    assert.equal(
      run.oldest,
      overrides.oldest ?? ownOldest(backups(...overrides.ages))
    );
  }
  // Without its time nobody can say that it ever was good.
  const unproven = baseBackup(t, {
    ages: week,
    list: ownList(backups(...week), ["made"]),
  });
  assert.notEqual(unproven.status, 0, unproven.said);
  assert.ok(
    unproven.said.includes(`${baseName(48)}: "" is not a time`),
    unproven.said
  );
  assert.ok(unproven.said.includes("FAILED, step: oldest"), unproven.said);
  // The first run has only the new one, which it has just compared.
  const first = baseBackup(t, { ages: [], list: null });
  assert.equal(first.read, 2, first.said);
});

const RUNBOOK = readFileSync(repoFile("docs/operations/pitr.md"), "utf8");
const IN_CONTAINER =
  "docker exec -u postgres (?:-e (\\S+)=(\\S+) )?\\S+ sh -c '";

/** Runs a command of the runbook as the container would: the one that holds `part`. */
const byRunbook = (box, part, values, env = {}) => {
  const found = [
    ...RUNBOOK.matchAll(new RegExp(`${IN_CONTAINER}([^'\n]*)'$`, "gmu")),
  ].filter(([, , , command]) => command.includes(part));
  assert.equal(found.length, 1, part);
  const [[, name, value, command]] = found;
  let text = command;
  for (const [placeholder, filled] of Object.entries(values)) {
    assert.ok(text.includes(placeholder), placeholder);
    text = text.replaceAll(placeholder, filled);
  }
  return box.run(
    "/bin/sh",
    [
      "-c",
      text
        .replaceAll(CONTAINER_DIR, `${box.scripts}/`)
        .replaceAll(BASE_RESULT, box.baseResult),
    ],
    { ...env, ...(name && { [name]: value }) }
  );
};

test("runbook: its commands take a refused one off the list and name the next one", (t) => {
  for (const [ages, next] of [
    [[72, 48, 24], 48],
    // The newest old one is damaged: the one before it still covers those days.
    [[50 * DAY, 43 * DAY, 7 * DAY], 50 * DAY],
    [[43 * DAY, 7 * DAY], 7 * DAY],
  ]) {
    const damaged = ages.findLast((age) => age > 35 * DAY) ?? ages[0];
    const run = baseBackup(t, {
      ages,
      oldest: oldestIs(baseName(damaged)),
      prepare: (box) => {
        const taken = byRunbook(box, "sed -i", { "<name>": baseName(damaged) });
        assert.equal(taken.status, 0, taken.stderr);
        const left = readFileSync(box.baseList, "utf8");
        const states = left
          .split("\n")
          .filter((line) => line.includes(baseName(damaged)))
          .map((line) => line.split(" ")[2]);
        // Still one of this server's own, so it is not reported as unknown.
        assert.ok(states.length > 0, left);
        assert.deepEqual([...new Set(states)], ["made"]);
        const named = byRunbook(box, "PITR_BASE_BACKUP_OLDEST", {
          "<name>": baseName(next),
        });
        assert.equal(named.status, 0, named.stderr);
        assert.equal(
          readFileSync(box.baseOldest, "utf8"),
          oldestIs(baseName(next))
        );
      },
    });
    assert.equal(run.status, 0, run.said);
    assert.equal(run.oldest, oldestIs(baseName(next)), run.said);
  }
});

test("runbook: taking good away leaves a rebuilt line on the list", (t) => {
  // A line from the journal is the only one of its backup.
  const box = sandbox(t);
  const [kept, other] = [72, 24].map(
    (age) => `${onList(hoursAgo(age))} ${baseName(age)} good\n`
  );
  writeFileSync(box.baseList, kept + other);
  const taken = byRunbook(box, "sed -i", { "<name>": baseName(72) });
  assert.equal(taken.status, 0, taken.stderr);
  assert.equal(
    readFileSync(box.baseList, "utf8"),
    kept.replace(" good", " made") + other
  );
});

test("runbook: after both records were lost, one line for each and one name repair them", (t) => {
  const listing = backups(48, 24);
  const lost = { listing, list: null, oldest: null };
  const add = (box, state) => {
    for (const { backup_name: name, time } of JSON.parse(listing)) {
      const added = byRunbook(box, 'echo "<time>', {
        "<time>": onList(time),
        "<name>": name,
        "<good or made>": state,
      });
      assert.equal(added.status, 0, added.stderr);
    }
  };
  const nameOldest = (box) =>
    byRunbook(box, "PITR_BASE_BACKUP_OLDEST", { "<name>": baseName(48) });
  for (const [prepare, said] of [
    [
      (box) => {
        add(box, "good");
        nameOldest(box);
      },
      null,
    ],
    // Half of it is not enough: the run fails until somebody has looked at all of it.
    [(box) => add(box, "good"), "does not remember the oldest"],
    [
      (box) => {
        add(box, "made");
        nameOldest(box);
      },
      `${baseName(48)}: "" is not a time`,
    ],
  ]) {
    const run = baseBackup(t, { ...lost, prepare });
    assert.equal(run.status === 0, said === null, run.said);
    assert.ok(run.said.includes(said ?? "finished"), run.said);
  }
});

const FROM_JOURNAL = /^ *journalctl .* -o cat \| (grep -E '[^']+') \| /mu;

test("runbook: its command finds the good ones in the journal", (t) => {
  const box = sandbox(t);
  const [, filter] = FROM_JOURNAL.exec(RUNBOOK);
  const { said, added } = baseBackup(t);
  const good = added.trimEnd().split("\n").at(-1);
  // A line of the same form that does not say "good" has to stay out.
  const other = good.replace(" good", " made");
  writeFileSync(join(box.root, "journal"), `${other}\n${said}`);
  const found = box.run("/bin/sh", ["-c", `${filter} <journal`]);
  assert.equal(found.stdout, `${good}\n`);
});

test("runbook: its check of an old generation looks into that one", (t) => {
  const box = sandbox(t);
  byRunbook(
    box,
    "--check",
    { "<name>": NEW, "<its time on the list>": LISTED },
    { PITR_WALG_GENERATION: "g2" }
  );
  const places = new Set(box.calls().map((call) => call.split("|")[1]));
  assert.deepEqual([...places], [`${BASE_PREFIX}/g1/${SYSTEM_ID}`]);
});

test("base backup: does not read a record that is too large", (t) => {
  const run = baseBackup(t, {
    STUB_FOLDER: folder({ [FILE_LIST]: [16_777_217, "13:22:07.4"] }),
  });
  assert.ok(run.said.includes("FAILED, step: folder"), run.said);
  assert.ok(run.said.includes("more than the 16777216 that"), run.said);
  assert.equal(run.read, 0);
});

test("base backup: with a window of no days the one before it still stays", (t) => {
  const run = baseBackup(t, { KEEP_DAYS: "0" });
  assert.equal(run.status, 0, run.said);
  assert.deepEqual(run.deletes, [`delete before ${baseName(24)} --confirm`]);
});

test("base backup: starts nothing while another one runs", (t) => {
  const box = sandbox(t);
  writeFileSync(box.baseResult, "started by the other one\n");
  const script = join(box.scripts, "pitr-base-backup.sh");
  const during = (args) =>
    box.run(
      "/bin/sh",
      ["-c", `exec 8>>base-result.lock; flock -n 8; "$0" ${args}`, script],
      { STUB_ARCHIVE_MODE: "on", STUB_BACKUPS: "[]", STUB_NEW: NEW }
    );
  const started = Date.now();
  const second = during("--confirm");
  assert.equal(second.status, 1, second.stderr);
  // Waiting here would use up the time that a deploy waits for the service's lock.
  assert.ok(Date.now() - started < 5000, "it waited for the other one");
  assert.ok(second.stderr.includes("still running"), second.stderr);
  assert.deepEqual(box.calls(), []);
  // The result belongs to the one that runs.
  assert.equal(
    readFileSync(box.baseResult, "utf8"),
    "started by the other one\n"
  );
  assert.equal(existsSync(box.baseList), false);
  const dry = during("");
  assert.equal(dry.status, 0, dry.stderr);
});

test("base backup: removes nothing next to one that this server did not make", (t) => {
  const own = backups(50 * DAY, 40 * DAY);
  for (const name of [...FOREIGN, `${baseName(40 * DAY)} x`]) {
    const listing = withForeign(own, name, 36 * DAY);
    for (const args of [["--confirm"], []]) {
      const run = baseBackup(t, { args, listing, list: ownList(own) });
      assert.notEqual(run.status, 0, run.said);
      assert.ok(run.said.includes("FAILED, step: unknown"), run.said);
      assert.deepEqual(run.deletes, []);
      // The new one is good all the same.
      if (args.length > 0) assert.match(run.added, LIST_GOOD);
    }
  }
});

test("base backup: a push that ignores the stop signal is killed", (t) => {
  const started = Date.now();
  const run = baseBackup(t, {
    limit: "timeout -k 1 1 wal-g backup-push",
    STUB_BASE_STUCK: "1",
  });
  assert.ok(Date.now() - started < 7000, "it waited for the push to end");
  assert.ok(run.result.endsWith(" push\n"), run.result);
  assert.deepEqual(run.deletes, []);
});

test("base backup: without --confirm it changes nothing", (t) => {
  for (const ages of [[], [24], [50 * DAY, 40 * DAY, 24]]) {
    const run = baseBackup(t, { args: [], ages });
    assert.equal(run.status, 0, run.said);
    assert.ok(run.said.includes("DRY RUN"), run.said);
    assert.equal(run.pushes, 0);
    assert.equal(run.result, null);
    assert.equal(run.added, "");
    assert.deepEqual(
      run.deletes,
      ages.length === 3 ? [`delete before ${baseName(40 * DAY)}`] : []
    );
  }
  for (const wrong of [
    { args: ["--yes"] },
    { args: ["--confirm", "now"] },
    { args: ["--confirm="] },
    { KEEP_DAYS: "-1" },
    { KEEP_DAYS: "5 weeks" },
  ]) {
    const run = baseBackup(t, wrong);
    assert.equal(run.status, 2, run.said);
    assert.equal(run.pushes, 0);
  }
});

const BASE_FAILURES = {
  "archiving is off": ["settings", { STUB_ARCHIVE_MODE: "off" }],
  "pages have no checksums": ["settings", { STUB_CHECKSUMS: "off" }],
  "the database does not answer": ["settings", { STUB_PSQL_EXIT: "2" }],
  "the bucket does not answer": ["bucket", { STUB_BACKUPS_EXIT: "1" }],
  "the push fails": ["push", { STUB_BASE_EXIT: "1" }],
  "the push fails because the name is taken": [
    "push",
    {
      STUB_BASE_EXIT: "1",
      STUB_BASE_SAYS: `INFO: Started backup with name ${NEW} at LSN 0/3000028\nERROR: backup "${NEW}" already exists`,
    },
  ],
  "the push fails after it wrote the new one": [
    "push",
    {
      STUB_BASE_EXIT: "1",
      STUB_BASE_SAYS: `INFO: Started backup with name ${NEW} at LSN 0/3000028\nINFO: Wrote backup with name ${NEW}`,
    },
  ],
  "WAL-G does not name the new one": ["listing", { STUB_BASE_SAYS: "INFO" }],
  "the bucket shows no new one": [
    "listing",
    { STUB_BACKUPS_AFTER: backups(48, 24) },
  ],
  "the bucket shows nothing at all": ["listing", { STUB_BACKUPS_AFTER: "" }],
  "a page is damaged": [
    "pages",
    {
      STUB_FILES: record("part_001.tar.zst", "backup_label.tar.zst").replace(
        '"/PG_VERSION":{}',
        '"/base/1/2":{"CorruptBlocks":{"CorruptBlocksCount":1}}'
      ),
    },
  ],
  "a page has a damaged header": [
    "pages",
    {
      STUB_BASE_SAYS: `WARNING: Invalid page header encountered: blockNo 1, path /x\nINFO: Wrote backup with name ${NEW}`,
    },
  ],
  "the file list cannot be read": ["folder", { STUB_FILES: "" }],
  "a restore would refuse its folder": [
    "folder",
    { STUB_FOLDER: folder({ "metadata.json": null }) },
  ],
  "the server's clock is behind the store's": [
    "folder",
    { STUB_MARKERS: listed([[MARKER_NAME, FINISHED]]).replace("2026", "2999") },
  ],
  "the bucket does not answer about its folder": [
    "folder",
    { STUB_LS_EXIT: "1" },
  ],
  "old ones cannot be removed": ["retention", { STUB_DELETE_EXIT: "1" }],
};

for (const [label, [step, overrides]] of Object.entries(BASE_FAILURES)) {
  test(`base backup: leaves a failure for the health check when ${label}`, (t) => {
    const same = overrides.STUB_BACKUPS_AFTER?.includes(baseName(48));
    const run = baseBackup(t, {
      ages: same ? [48, 24] : [50 * DAY, 40 * DAY],
      ...overrides,
      ...(same && { STUB_BACKUPS: overrides.STUB_BACKUPS_AFTER }),
    });
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.said.includes(`FAILED, step: ${step}`), run.said);
    assert.ok(run.result.startsWith("failed 20"), run.result);
    assert.ok(run.result.endsWith(` ${step}\n`), run.result);
    assert.equal(run.deletes.length, step === "retention" ? 1 : 0);
    // Known as this server's own from the moment it exists, and good only when checked.
    if (step === "pages" || step === "folder") {
      assert.match(run.added, LIST_MADE);
    }
    if (step === "push") {
      const taken = overrides.STUB_BASE_SAYS?.includes("already exists");
      if (taken) assert.equal(run.added, "");
      else assert.match(run.added, LIST_MADE);
    }
    if (step === "listing") assert.match(run.added, LIST_MADE_OR_NOTHING);
    const dry = baseBackup(t, { args: [], ...overrides });
    assert.equal(dry.result, null, "a dry run left a result");
  });
}

const COMMENT_LINE = /^\s*#.*$/gmu;
const CORE_LOCK = /^flock -w (\d+) 9 /mu;
const LIMITED = /timeout -k (\d+) (\d+) (?:wal-g|psql) /gu;
const ASKED = /(?:wal-g|psql) /gu;
const FOLDER_LIMIT = /[=] --check \]; then\n\s+limit=(\d+)\n/u;
const FOLDER_ASK = /^ {2}TZ=UTC timeout -k (\d+) "\$limit" wal-g st "\$@"/mu;
const FOLDER_ASKED = /^\s+ask /gmu;
const FOLDER_READ = /^ {2}timeout -k (\d+) "\$limit" perl /mu;
const FOLDER_COMPARED = /^\s+compare(?: &&)?$/gmu;
const FOLDER_CHECKS = /pitr-fetch\.sh --check /gu;

test("base backup: ends before a waiting deploy gives up on the lock", () => {
  const script = readFileSync(
    repoFile("infra/postgres/pitr/pitr-base-backup.sh"),
    "utf8"
  ).replace(COMMENT_LINE, "");
  // Each limit, and what a command that ignores it gets on top. The dry run's own calls
  // are in this sum too, which covers the settings query that runs twice.
  const limits = [...script.matchAll(LIMITED)].map(
    ([, grace, limit]) => Number(grace) + Number(limit)
  );
  assert.equal(limits.length, [...script.matchAll(ASKED)].length);
  // The folder check has limits of its own. It runs for the new one and for the one kept.
  const check = readFileSync(
    repoFile("infra/postgres/pitr/pitr-fetch.sh"),
    "utf8"
  );
  const limit = Number(FOLDER_LIMIT.exec(check)[1]);
  const once =
    (limit + Number(FOLDER_ASK.exec(check)[1])) *
      check.match(FOLDER_ASKED).length +
    (limit + Number(FOLDER_READ.exec(check)[1])) *
      check.match(FOLDER_COMPARED).length;
  assert.equal(check.match(FOLDER_COMPARED).length, 2);
  assert.equal(check.split(" perl ").length, 2);
  limits.push(once * script.match(FOLDER_CHECKS).length);
  const core = readFileSync(repoFile("scripts/production/core.sh"), "utf8");
  const [, wait] = CORE_LOCK.exec(core);
  assert.ok(limits.reduce((sum, limit) => sum + limit, 0) < Number(wait));
});

const unit = (kind) =>
  readFileSync(
    repoFile(`infra/postgres/systemd/grenmet-base-backup@.${kind}`),
    "utf8"
  );
const EXEC_START = /^ExecStart=\/bin\/sh -c '(.*)'$/mu;

test("timer: runs the script in that environment's database, under the deploy's lock", (t) => {
  const box = sandbox(t);
  for (const name of ["flock", "docker"]) {
    const next = name === "flock" ? 'shift 3; exec "$@"' : "exit 7";
    const path = join(box.root, "bin", name);
    writeFileSync(
      path,
      `#!/bin/sh\necho "${name} $*" >>"$STUB_LOG"\n${next}\n`
    );
    chmodSync(path, 0o755);
  }
  // As systemd reads it: %i is the environment, $$ a dollar sign.
  const command = (environment) =>
    EXEC_START.exec(unit("service"))[1]
      .replaceAll("%i", environment)
      .replaceAll("$$", () => "$");
  for (const [environment, database] of [
    ["staging", "grenmet-staging-db-1"],
    ["production", "grenmet-db-1"],
  ]) {
    const { status } = box.run("/bin/sh", ["-c", command(environment)]);
    assert.equal(status, 7, "the script's exit code is lost");
    const [flock, docker] = box.calls().slice(-2);
    const run = `docker exec -u postgres ${database} sh ${CONTAINER_DIR}pitr-base-backup.sh --confirm`;
    assert.equal(docker, run);
    assert.equal(
      flock,
      `flock -w 1800 /var/lock/grenmet-core-${environment}.lock ${run}`
    );
  }
  const before = box.calls().length;
  assert.equal(box.run("/bin/sh", ["-c", command("other")]).status, 2);
  assert.equal(box.calls().length, before);
});

test("runbook: a base backup by hand goes through the service, which takes the lock", () => {
  const runbook = readFileSync(repoFile("docs/operations/pitr.md"), "utf8");
  // Only the service runs the script with --confirm.
  assert.equal(runbook.includes("pitr-base-backup.sh --confirm"), false);
  assert.ok(
    runbook.includes("sudo systemctl start grenmet-base-backup@staging.service")
  );
});

test("timer: every week, also after the server was off, and never by itself", () => {
  const timer = unit("timer");
  assert.ok(timer.includes("\nOnCalendar=Sun *-*-* 03:00:00 UTC\n"));
  assert.ok(timer.includes("\nPersistent=true\n"));
  // Only the timer can be enabled, by hand: no deploy or workflow names it.
  assert.equal(unit("service").includes("[Install]"), false);
  for (const path of [
    "scripts/production/core.sh",
    ".github/workflows/deploy.yml",
  ]) {
    const text = readFileSync(repoFile(path), "utf8");
    assert.equal(text.includes("base-backup"), false, path);
  }
});

// pitr-fetch.sh: a restore reads a base backup only when its folder is as the backup left it.

const ASK_LIMIT = "\nlimit=120\n";
const UNTIL = "2026-12-21 01:15:00+00";
const AUTO_CONF = "postgresql.auto.conf";

function fetchBase(
  t,
  {
    name = NEW,
    time = LISTED,
    until = UNTIL,
    args,
    prepare,
    limit,
    ...overrides
  } = {}
) {
  const box = sandbox(t);
  const target = join(box.root, "18", "restored");
  prepare?.(target);
  if (limit) {
    const path = join(box.scripts, "pitr-fetch.sh");
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes(ASK_LIMIT));
    writeFileSync(path, text.replace(ASK_LIMIT, limit));
  }
  const { status, stdout, stderr } = box.run(
    join(box.scripts, "pitr-fetch.sh"),
    args ?? [target, name, time, until],
    withRealSizes({ ...AS_LEFT, ...overrides })
  );
  const calls = box.calls().map((call) => call.split("|")[0]);
  return {
    status,
    said: stdout + stderr,
    fetched: calls.some((call) => call.startsWith("backup-fetch ")),
    read: calls.filter((call) => call.startsWith("st cat ")).length,
    pauses: calls.filter((call) => call.startsWith("sleep ")),
    restored: existsSync(join(target, "PG_VERSION")),
    recovers: existsSync(join(target, "recovery.signal")),
    parent: existsSync(target) ? statSync(dirname(target)).mode % 0o1000 : null,
    settings: existsSync(join(target, AUTO_CONF))
      ? readFileSync(join(target, AUTO_CONF), "utf8")
      : null,
    unchecked: existsSync(`${target}.unchecked`),
  };
}

test("fetch: accepts a recorded size without the two files that WAL-G does not wait for", (t) => {
  for (const missing of [434, 439, 434 + 439]) {
    const run = fetchBase(t, {
      STUB_MARKER: `{"CompressedSize":${DATA_BYTES - missing}}`,
    });
    assert.equal(run.status, 0, run.said);
    assert.ok(run.restored);
  }
});

test("fetch: restores a base backup whose folder is as the backup left it", (t) => {
  for (const time of [LISTED, "2026-12-21T13:21:20Z", "2026-12-21T13:32:00Z"]) {
    const run = fetchBase(t, { time });
    assert.equal(run.status, 0, run.said);
    assert.ok(run.restored);
    assert.equal(run.unchecked, false);
    assert.equal(run.said.split("as the backup left them").length, 3);
  }
});

const OWN_COMMAND = "restore_command = 'wal-g wal-fetch %f %p'";

test("fetch: writes the settings of the restore, after those of the backup", (t) => {
  const before = "restore_command = 'wal-g wal-fetch %f %p'\nwork_mem = '8MB'";
  for (const until of [UNTIL, "2026-12-21 01:15:00.123456+00"]) {
    const run = fetchBase(t, { until, STUB_AUTO_CONF: before });
    assert.equal(run.status, 0, run.said);
    assert.ok(run.recovers);
    // PostgreSQL runs as another user than this script, and has to get there.
    assert.equal(run.parent, 0o755);
    // On the timeline of its base backup, and open for writing at the end.
    assert.equal(
      run.settings,
      [
        before,
        OWN_COMMAND,
        `recovery_target_time = '${until}'`,
        "recovery_target_timeline = current",
        "recovery_target_action = promote",
        "",
      ].join("\n")
    );
  }
});

test("fetch: leaves no data directory when the backup's settings run other commands", (t) => {
  const others = "the restored settings can run other commands";
  for (const [overrides, said, shown] of [
    [{ STUB_CONF: "include_dir = 'conf.d'" }, others],
    [{ STUB_CONF: "include_if_exists = 'x'" }, others],
    [{ STUB_CONF: "archive_library = 'x'" }, others],
    // Whatever bytes the files hold.
    [
      { STUB_CONF: "include = 'x' # \\0351", LC_ALL: "C.UTF-8" },
      others,
      "include = 'x'",
    ],
    [
      { STUB_CONF: "# \\0000\ninclude = 'x'", LC_ALL: "C.UTF-8" },
      others,
      "include = 'x'",
    ],
    [{ STUB_CONF: "  Shared_Preload_Libraries = 'x'" }, others],
    [{ STUB_CONF: "data_directory = '/x'" }, others],
    [{ STUB_AUTO_CONF: "ssl_passphrase_command = 'x'" }, others],
    [{ STUB_AUTO_CONF: "restore_command = 'x'" }, others],
    // The one file has the expected line, and the other cannot be read.
    [{ STUB_NO_CONF: "1" }, "could not be read", ""],
  ]) {
    const run = fetchBase(t, overrides);
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.fetched);
    assert.equal(run.restored, false);
    assert.ok(run.said.includes(said), run.said);
    assert.ok(
      run.said.includes(shown ?? Object.values(overrides)[0]),
      run.said
    );
    assert.ok(run.said.includes(UNCLEAR), run.said);
  }
});

const part = (name, file) => ({
  STUB_FOLDER: folder({ [`${PARTS}${name}`]: file }),
});
const DIFFERS = `STOPPED: the folder of ${NEW} is not as the backup left it.`;
const UNCLEAR = "STOPPED by the error above.";
const DAMAGED = `STOPPED: ${NEW} was made with damaged pages`;
const RECORD_PARTS =
  '{"TarFileSets":{"part_001.tar.zst":["/x"],"backup_label.tar.zst":["/x"]}}';
const CHANGED = {
  "a file was added": [
    part("part_002.tar.zst", [0, "13:22:06"]),
    "part_002.tar.zst is not in the backup's record",
  ],
  "a file was added in a folder below": [
    part("x/part_001.tar.zst", [0, "13:22:06"]),
    "x/part_001.tar.zst is not in the backup's record",
  ],
  "a file with an unusual name was added": [
    part("part_001.tar.zst x", [0, "13:22:06"]),
    "a file with an unusual name, stored at 2026-12-21 13:22:06 UTC, is not in the backup's record",
  ],
  // What was seen counts more than what cannot be read.
  "a file was added and the record is too large": [
    {
      STUB_FOLDER: folder({
        [`${PARTS}part_001.tar.zst x`]: [0, "13:22:06"],
        [FILE_LIST]: [16_777_217, "13:22:07.4"],
      }),
    },
    "a file with an unusual name",
  ],
  "the listing has a line of another form": [
    { STUB_FOLDER: `${folder()}dir 0 x\n` },
    "a line of the listing cannot be read",
  ],
  "a file was replaced by one of the same size": [
    part("part_001.tar.zst", [5_629_718, "13:22:08"]),
    "part_001.tar.zst is newer than the finish marker",
  ],
  "a file was replaced within the same second": [
    part("pg_control.tar.zst", [439, "13:22:07.451"]),
    "pg_control.tar.zst is newer than the finish marker",
  ],
  "the record itself was replaced": [
    { STUB_FOLDER: folder({ [FILE_LIST]: [RECORD_SIZE, "15:00:00"] }) },
    "files_metadata.json is newer than the finish marker",
  ],
  "a file is larger": [
    part("part_001.tar.zst", [5_629_718 + 434 + 439 + 1, "13:22:06"]),
    `the data files hold ${DATA_BYTES + 434 + 439 + 1} bytes, the backup recorded ${DATA_BYTES}`,
  ],
  "a file is smaller": [
    part("part_001.tar.zst", [5_629_717, "13:22:06"]),
    `the data files hold ${DATA_BYTES - 1} bytes, the backup recorded ${DATA_BYTES}`,
  ],
  // Less than all of it, but not by one of the two small files, or by both.
  "the recorded size leaves out something else": [
    { STUB_MARKER: `{"CompressedSize":${DATA_BYTES - 435}}` },
    `the data files hold ${DATA_BYTES} bytes, the backup recorded ${DATA_BYTES - 435}`,
  ],
  "a file is missing": [
    { STUB_FOLDER: folder({ "metadata.json": null }) },
    "a recorded file is missing",
  ],
  "a file is listed twice": [
    {
      STUB_FOLDER: listed([
        ...Object.entries(FOLDER),
        ["metadata.json", FOLDER["metadata.json"]],
      ]),
    },
    "metadata.json is there twice",
  ],
  "the finish marker is later than the server's list": [
    { time: "2026-12-21T13:21:07Z" },
    "later than the server's list says",
  ],
  "the finish marker is much earlier than the server's list": [
    { time: "2026-12-21T13:32:08Z" },
    "long before the server's list says",
  ],
  "the finish marker is later than the list and cannot be read": [
    { time: "2026-12-21T13:21:07Z", STUB_MARKER: "<html>" },
    "later than the server's list says",
  ],
  "there is no finish marker": [
    { STUB_MARKERS: listed([]) },
    "lists 0 finish markers",
  ],
  "there are two finish markers": [
    {
      STUB_MARKERS: listed([
        [MARKER_NAME, FINISHED],
        [MARKER_NAME, [503, "15:00:00"]],
      ]),
    },
    "lists 2 finish markers",
  ],
  "the backup builds on another one": [
    {
      STUB_MARKER: `{"deltaFrom":"base_0","CompressedSize":${DATA_BYTES}}`,
    },
    "builds on another one",
  ],
  "the backup recorded no size": [{ STUB_MARKER: "{}" }, "recorded no size"],
  "the recorded size is not a number": [
    { STUB_MARKER: `{"CompressedSize":"${DATA_BYTES}\\n"}` },
    "recorded no size",
  ],
  "the backup recorded no data files": [
    { STUB_FILES: "{}" },
    "recorded no data files",
  ],
  "the backup recorded no list of files": [
    { STUB_FILES: RECORD_PARTS },
    "recorded no list of files",
  ],
  "the record's list of files is empty": [
    { STUB_FILES: `{"Files":{},${RECORD_PARTS.slice(1)}` },
    "recorded no list of files",
  ],
  "the record cannot be read": [
    { STUB_FILES: "<html>" },
    "cannot read record.json",
  ],
};
const WITH_DAMAGE = {
  STUB_FILES: `{"Files":{"/base/1/1":{},"/base/1/2":{"CorruptBlocks":{"CorruptBlocksCount":1}}},${RECORD_PARTS.slice(1)}`,
};
const NOT_FIT = {
  "the backup holds damaged pages": [
    WITH_DAMAGE,
    "1 of its files held damaged",
  ],
  // Then somebody changed it too, and that is what counts.
  "a damaged backup's folder was changed": [
    { ...WITH_DAMAGE, ...part("part_002.tar.zst", [9, "13:22:06"]) },
    "is not in the backup's record",
    DIFFERS,
  ],
};
const NOT_CHECKED = {
  "the store lists nothing": [{ STUB_FOLDER: "" }, "gave no listing"],
  "the store does not answer": [
    { STUB_LS_EXIT: "1" },
    `${NEW}: the store did not answer "wal-g st ls basebackups_005/": exit 1`,
  ],
  "the store does not answer in time": [
    { STUB_LS_STUCK: "1", limit: "\nlimit=1\n" },
    `${NEW}: the store did not answer "wal-g st ls basebackups_005/": nothing came in 1 seconds`,
  ],
  "reading the answers takes too long": [
    { STUB_PERL_STUCK: "1", limit: "\nlimit=1\n" },
    `${NEW}: the answers were not compared within 1 seconds`,
  ],
  "the store's listing is too large to read": [
    { MAX_RECORD_BYTES: "99" },
    `${NEW}: the store's listing has `,
  ],
  "the record is too large for the default limit only": [
    {
      STUB_FOLDER: folder({ [FILE_LIST]: [16_777_217, "13:22:07.4"] }),
      MAX_RECORD_BYTES: "16777217",
    },
    `${FILE_LIST} is not the 16777217 bytes that the store lists`,
  ],
  "the store gives another record than it lists": [
    { STUB_FOLDER: folder({ [FILE_LIST]: [RECORD_SIZE + 1, "13:22:07.4"] }) },
    `${FILE_LIST} is not the ${RECORD_SIZE + 1} bytes that the store lists`,
  ],
  "the store gives another finish marker than it lists": [
    { STUB_MARKERS: listed([[MARKER_NAME, [MARKER_SIZE + 1, "13:22:07.45"]]]) },
    `the finish marker is not the ${MARKER_SIZE + 1} bytes that the store lists`,
  ],
  "the name is not one of a base backup": [
    { name: "LATEST" },
    "not the name of a base backup",
  ],
  "the time is not one of the list": [
    { time: "tomorrow" },
    `${NEW}: "tomorrow" is not a time as the server's list writes it`,
  ],
  // The bucket cannot say whether it ever passed its checks.
  "nobody knows its time": [{ time: "unknown" }, '"unknown" is not a time'],
  "it has no time": [{ time: "" }, `${NEW}: "" is not a time`],
  "the target time is in no zone": [
    { until: "2026-12-21 01:15:00" },
    '"2026-12-21 01:15:00" is not a target time in UTC',
  ],
  "the target time is in Grenada time": [
    { until: "2026-12-20 21:15:00-04" },
    "is not a target time in UTC",
  ],
};

const STOPS = [
  ...Object.entries(CHANGED).map(([label, stop]) => [label, ...stop, DIFFERS]),
  ...Object.entries(NOT_FIT).map(([label, [change, said, last = DAMAGED]]) => [
    label,
    change,
    said,
    last,
  ]),
  ...Object.entries(NOT_CHECKED).map(([label, stop]) => [
    label,
    ...stop,
    UNCLEAR,
  ]),
];
for (const [label, overrides, expected, last] of STOPS) {
  test(`fetch: stops before the download when ${label}`, (t) => {
    const run = fetchBase(t, overrides);
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.said.includes(expected), run.said);
    assert.ok(run.said.includes(last), run.said);
    assert.equal(run.fetched, false);
    assert.equal(run.restored || run.unchecked, false);
  });
}

test("fetch: does not read a record that was replaced or is too large", (t) => {
  for (const [record, last, said] of [
    [[RECORD_SIZE, "15:00:00"], DIFFERS, "is newer than the finish marker"],
    [null, DIFFERS, "is missing"],
    [[16_777_217, "13:22:07.4"], UNCLEAR, "more than the 16777216 that"],
  ]) {
    const run = fetchBase(t, {
      STUB_FOLDER: folder({ [FILE_LIST]: record }),
    });
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.said.includes(`${NEW}: ${FILE_LIST} `), run.said);
    assert.ok(run.said.includes(said), run.said);
    assert.ok(run.said.includes(last), run.said);
    assert.equal(run.read, 0);
    assert.equal(run.fetched, false);
  }
});

test("fetch: asks again after the download when no answer comes", (t) => {
  const run = fetchBase(t, { STUB_DOWN_AFTER: "2" });
  assert.equal(run.status, 0, run.said);
  assert.ok(run.restored);
  assert.deepEqual(run.pauses, ["sleep 5", "sleep 30"]);
  const down = fetchBase(t, { STUB_DOWN_AFTER: "9" });
  assert.notEqual(down.status, 0, down.said);
  assert.equal(down.restored, false);
  assert.ok(down.said.includes(UNCLEAR), down.said);
  assert.equal(down.pauses.length, 4);
  // Before the download it costs nothing to run it again.
  assert.deepEqual(fetchBase(t, { STUB_LS_EXIT: "1" }).pauses, []);
});

// The runbook repairs a folder only when every line says that a file is not in the record.
test("fetch: says one thing about a file that was added later", (t) => {
  for (const name of ["part_002.tar.zst", "part_002.tar.zst x"]) {
    const run = fetchBase(t, part(name, [0, "15:00:00"]));
    const lines = run.said
      .split("\n")
      .filter((line) => line.startsWith(`${NEW}: `));
    assert.equal(lines.length, 1, run.said);
    assert.ok(lines[0].endsWith(" is not in the backup's record"), run.said);
  }
});

test("fetch: leaves no data directory when the folder changes during the download, or that fails", (t) => {
  for (const [last, overrides] of [
    [
      DIFFERS,
      {
        STUB_FOLDER_AFTER: folder({
          [`${PARTS}part_002.tar.zst`]: [9, "13:30:00"],
        }),
      },
    ],
    [UNCLEAR, { STUB_FETCH_EXIT: "1" }],
  ]) {
    const run = fetchBase(t, overrides);
    assert.notEqual(run.status, 0, run.said);
    assert.ok(run.fetched);
    assert.equal(run.restored, false);
    // Never a second question about a folder that differs.
    assert.deepEqual(run.pauses, []);
    assert.ok(run.said.includes(last), run.said);
  }
});

test("fetch: needs all its values and an unused data directory", (t) => {
  for (const args of [
    [],
    ["/x", NEW, LISTED],
    ["/x", NEW, LISTED, UNTIL, "x"],
    ["--check", NEW],
    ["--check", NEW, LISTED, UNTIL],
    ["--chekc", NEW, LISTED, UNTIL],
  ]) {
    const run = fetchBase(t, { args });
    assert.equal(run.status, 2, run.said);
    assert.equal(run.fetched, false);
  }
  for (const suffix of ["", ".unchecked"]) {
    const run = fetchBase(t, {
      prepare: (target) => mkdirSync(`${target}${suffix}`, { recursive: true }),
    });
    assert.notEqual(run.status, 0, run.said);
    assert.equal(run.fetched, false);
  }
});

const DIRECT_FETCH = /^\s*wal-g backup-fetch /mu;
const CHECKED_FETCH =
  /\bsh \/opt\/grenmet\/pitr\/pitr-fetch\.sh \S+ "\$base" "\$listed" "\$[t1]"/iu;

test("fetch: the runbook and the drill restore only through the folder check", () => {
  for (const path of [
    "docs/operations/pitr.md",
    "infra/postgres/pitr/pitr-drill.sh",
  ]) {
    const text = readFileSync(repoFile(path), "utf8");
    assert.match(text, CHECKED_FETCH, path);
    assert.doesNotMatch(text, DIRECT_FETCH, path);
  }
});

const SETTING = /^(\w+) = /gmu;
const RESET = /-c ["']alter system reset (\w+)["']/gu;

test("restore: what a restore sets is taken out again after it", (t) => {
  const set = [...fetchBase(t).settings.matchAll(SETTING)].map(
    ([, name]) => name
  );
  assert.equal(set.length, 4);
  for (const path of [
    "docs/operations/pitr.md",
    "infra/postgres/pitr/pitr-drill.sh",
  ]) {
    const text = readFileSync(repoFile(path), "utf8");
    const reset = [...text.matchAll(RESET)].map(([, name]) => name);
    assert.deepEqual(reset, set, path);
  }
});

const RESTORE_BLOCK = /^```bash\n(\(\n[^`]*pitr-fetch\.sh[^`]*\n\))\n```$/mu;
// It answers the three questions of the block, and notes every call.
const DOCKER = `#!/bin/sh
printf '%s\\n' "$*" >>"$STUB_LOG"
case "$*" in
  "container inspect pitr-test") exit "\${STUB_CONTAINER:-1}" ;;
  "volume inspect pitr-test") exit "\${STUB_VOLUME:-1}" ;;
  *pitr-fetch.sh*) exit "\${STUB_FETCH:-0}" ;;
esac
`;

function restoreByRunbook(t, overrides = {}) {
  const [, block] = RESTORE_BLOCK.exec(
    readFileSync(repoFile("docs/operations/pitr.md"), "utf8")
  );
  const box = sandbox(t);
  const docker = join(box.root, "bin", "docker");
  writeFileSync(docker, DOCKER);
  chmodSync(docker, 0o755);
  const { status, stdout, stderr } = box.run("/bin/bash", ["-c", block], {
    HOME: box.root,
    T: UNTIL,
    BASE: NEW,
    LISTED,
    PITR_POSTGRES_IMAGE: "image",
    WALG_S3_PREFIX: BASE_PREFIX,
    ...overrides,
  });
  const calls = box.calls();
  return {
    status,
    said: stdout + stderr,
    created: calls.some((call) => call.startsWith("volume create ")),
    fetched: calls.find((call) => call.includes("pitr-fetch.sh")),
    started: calls.some((call) => call.startsWith("run -d --name pitr-test ")),
  };
}

test("runbook: the restore starts the copy only when every step before it worked", (t) => {
  const run = restoreByRunbook(t);
  assert.equal(run.status, 0, run.said);
  assert.ok(run.started);
  // Where the image of PostgreSQL 18 looks for its data.
  assert.ok(
    run.fetched.endsWith(
      ` /var/lib/postgresql/18/docker ${NEW} ${LISTED} ${UNTIL}`
    ),
    run.fetched
  );
  for (const [overrides, said] of [
    [{ STUB_FETCH: "1" }, ""],
    [{ STUB_FETCH: "3" }, ""],
    [{ BASE: undefined }, "BASE"],
    [{ LISTED: undefined }, "LISTED"],
  ]) {
    const stopped = restoreByRunbook(t, overrides);
    assert.notEqual(stopped.status, 0, stopped.said);
    assert.ok(stopped.said.includes(said), stopped.said);
    assert.equal(stopped.started, false, stopped.said);
  }
  // A copy from an earlier attempt would be taken for this one.
  for (const taken of ["STUB_CONTAINER", "STUB_VOLUME"]) {
    const stopped = restoreByRunbook(t, { [taken]: "0" });
    assert.notEqual(stopped.status, 0, stopped.said);
    assert.ok(stopped.said.includes("STOP"), stopped.said);
    assert.equal(stopped.created || stopped.started, false);
  }
});

test("health: exits non-zero while refused pushes are on record, without quoting the record", (t) => {
  const last = "2026-12-21T10:00:00Z anything a file can hold";
  const result = health(
    t,
    {},
    `2026-12-20T10:00:00Z 000000010000000000000001\n${last}\n`
  );
  assert.notEqual(result.status, 0, result.stdout);
  assert.ok(result.stdout.includes("2 refused pushes"), result.stdout);
  assert.equal(result.stdout.includes("anything"), false, result.stdout);
  assert.equal(health(t, {}, "").status, 0);
});

test("health: exits non-zero when nothing was ever archived", (t) => {
  // What the archiver query returns then: no age, and counted as failing.
  const result = health(t, { STUB_ARCHIVER: "-1|1" });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
});

test("health: exits non-zero when the database cannot be queried", (t) => {
  const result = health(t, { STUB_PSQL_EXIT: "2" });
  assert.notEqual(result.status, 0, result.stdout);
});

test("health: exits non-zero when the archive prefix cannot be built", (t) => {
  const result = health(t, { PITR_WALG_GENERATION: "1" });
  assert.notEqual(result.status, 0, result.stdout);
});

// Image and overlay: no Docker here, so read what Docker would be told.

const CONTINUATION = /\\\n/gu;

/** Instructions with comments removed and continuation lines joined. */
const instructions = (text) =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n")
    .replace(CONTINUATION, " ")
    .split("\n")
    .filter((line) => line.trim());

const FROM = /^FROM\s/u;
const PINNED_FROM =
  /^FROM\s+(?:--\S+\s+)*\S+@sha256:[0-9a-f]{64}(?:\s+AS\s+\S+)?\s*$/iu;
const WALG_SOURCE =
  /^ADD https:\/\/github\.com\/wal-g\/wal-g\.git#[0-9a-f]{40} \/src$/u;
// The command git, not the file name .git.
const FETCHES = /^(?:ADD|RUN)\s.*(?:https?:|(?<!\.)\b(?:curl|wget|git)\s)/u;
// Not over files named .git: there the sum would differ on every machine that builds it.
const SOURCE_SUM =
  /^RUN sum=\$\(find \/src -type f ! -name \.git -print0 \| LC_ALL=C sort -z \| xargs -0 sha256sum \| sha256sum\) +&& \{ \[ "\$sum" = "[0-9a-f]{64} {2}-" \] \|\| \{ [^}]*exit 1; \}; \} +&& go build /u;
// Each of these lets a build use a module that go.sum does not name, or not check it.
const UNCHECKED_MODULES =
  /-mod[= ]|\bGO(?:FLAGS|SUMDB|NOSUMDB|NOSUMCHECK|PRIVATE|INSECURE|PROXY)\b/u;
const WALG_VERSION = /\bwalgVersion=(\S+) .* main\.version=([^\s"]+)"/u;

const dockerfile = () =>
  instructions(
    readFileSync(repoFile("infra/postgres/pitr/Dockerfile"), "utf8")
  );

test("image: every base image is pinned by digest", () => {
  const bases = dockerfile().filter((line) => FROM.test(line));
  assert.ok(bases.length > 0, "no FROM instruction");
  for (const base of bases) {
    assert.match(base, PINNED_FROM);
  }
});

test("image: WAL-G is built from one commit, with modules that have a checksum", () => {
  const lines = dockerfile().map((line) => line.trim());
  const [source, ...others] = lines.filter((line) => FETCHES.test(line));
  assert.match(source, WALG_SOURCE);
  assert.deepEqual(others, []);
  const builds = lines.filter((line) => line.includes("go build"));
  assert.equal(builds.length, 1);
  assert.match(builds[0], SOURCE_SUM);
  assert.doesNotMatch(lines.join("\n"), UNCHECKED_MODULES);
  // What WAL-G says, what the image scan reads and what the build checks are one version.
  const [, says, scanned] = WALG_VERSION.exec(builds[0]) ?? [];
  assert.equal(says, scanned);
  assert.ok(lines.at(-1).includes(`wal-g --version | grep -F '${says}'`));
});

const COPIED = /^COPY\s+--chmod=0755\s+(.+)\s+\/opt\/grenmet\/pitr\/$/u;
const SPACES = /\s+/u;
const BASE_DIGEST = /@(sha256:[0-9a-f]{64})$/u;
const BASE_LABEL =
  /\borg\.opencontainers\.image\.base\.digest=(sha256:[0-9a-f]{64})(?:\s|$)/u;

test("image: holds all the scripts, and the overlay mounts nothing over them", () => {
  // A mounted copy can be empty for a moment, and `sh` exits 0 on an empty script:
  // PostgreSQL would then delete WAL that is stored nowhere.
  const copied = dockerfile()
    .map((line) => COPIED.exec(line.trim())?.[1].split(SPACES))
    .find(Boolean);
  assert.deepEqual(copied?.sort(), [...SCRIPTS].sort());
  assert.equal(overlayText().includes("volumes:"), false);
});

test("image: the start script's gosu is ours, which hands over to setpriv", (t) => {
  const lines = dockerfile().map((line) => line.trim());
  const copied = lines.indexOf("COPY --chmod=0755 gosu.sh /usr/local/bin/gosu");
  // The image scan still counts a program that is replaced but was never deleted.
  const deleted = lines.indexOf("RUN rm /usr/local/bin/gosu");
  assert.ok(deleted !== -1 && deleted < copied);
  const bin = mkdtempSync(join(tmpdir(), "pitr-gosu-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const stubs = {
    getent:
      '[ "$1 $2" = "passwd postgres" ] || exit 2; echo "postgres:x:999:998::/home/pg:/bin/sh"',
    id: '[ "$1 $2" = "-g postgres" ] || exit 1; echo 998',
    setpriv: 'printf "%s|" "$PPID" "$HOME" "$@"',
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  const gosu = (...args) =>
    spawnSync("sh", [repoFile("infra/postgres/pitr/gosu.sh"), ...args], {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: "/root" },
    });
  const run = gosu("postgres", "docker-entrypoint.sh", "-c", "a b");
  assert.equal(run.status, 0, run.stderr);
  // Our own process id first: it replaced itself, so PostgreSQL gets Docker's signals.
  assert.equal(
    run.stdout,
    `${process.pid}|/home/pg|--reuid|postgres|--regid|998|--init-groups|--|docker-entrypoint.sh|-c|a b|`
  );
  // Never the command as root: no such user, or no command at all.
  for (const args of [["nobody-here", "id"], ["postgres"], []]) {
    const refused = gosu(...args);
    assert.notEqual(refused.status, 0);
    assert.equal(refused.stdout, "");
  }
});

test("image: its label names the base image it is built on", () => {
  // scripts/production/core.sh refuses the image unless this equals CORE_POSTGRES_IMAGE.
  const base = dockerfile().findLast((line) => FROM.test(line));
  const labels = dockerfile().filter((line) => line.startsWith("LABEL "));
  const digest = BASE_DIGEST.exec(base.trim())?.[1];
  assert.ok(digest);
  assert.equal(BASE_LABEL.exec(labels.join(" "))?.[1], digest);
});

const ARCHIVE_COMMAND =
  /^\s+- archive_command=sh \/opt\/grenmet\/pitr\/walg-archive\.sh %p$/mu;

test("overlay: archiving runs the script from the image", () => {
  assert.match(overlayText(), ARCHIVE_COMMAND);
});

const overlayText = () =>
  readFileSync(
    repoFile("infra/docker/docker-compose.pitr.yml"),
    "utf8"
  ).replace(COMMENT_LINE, "");
const IMAGE_VALUE = /^ {4}image:\s*(.+?)\s*$/gmu;
const REQUIRED_IMAGE = /^\$\{PITR_POSTGRES_IMAGE:\?[^}]*\}$/u;

test("overlay: the db image is PITR_POSTGRES_IMAGE, required, with no default", () => {
  const images = [...overlayText().matchAll(IMAGE_VALUE)].map(
    (match) => match[1]
  );
  // ":?" makes compose stop when the variable is unset or empty.
  assert.equal(images.length, 1, "expected one image, for db");
  assert.match(images[0], REQUIRED_IMAGE);
});

const STORE_LIMIT = /timeout (\d+) wal-g /gu;
const DEPLOY_LIMIT = /timeout (\d+) docker compose .*pitr-health\.sh/u;
const DAILY_LIMIT = /^PITR_CHECK_SECONDS = (\d+)$/mu;

test("health: every question to the bucket ends before the callers stop waiting", () => {
  const script = readFileSync(
    repoFile("infra/postgres/pitr/pitr-health.sh"),
    "utf8"
  ).replace(COMMENT_LINE, "");
  const limits = [...script.matchAll(STORE_LIMIT)].map((m) => Number(m[1]));
  assert.equal(limits.length, script.split("wal-g ").length - 1);
  const total = limits.reduce((sum, limit) => sum + limit, 0);
  for (const [path, limit] of [
    ["scripts/production/core.sh", DEPLOY_LIMIT],
    ["scripts/monitoring/daily_receipts.py", DAILY_LIMIT],
  ]) {
    const [, seconds] = limit.exec(readFileSync(repoFile(path), "utf8"));
    assert.ok(total < Number(seconds), `${path}: ${total} >= ${seconds}`);
  }
});

const APPROVED_IMAGE =
  /^ghcr\.io\/barrels-grenada\/postgres-walg@sha256:[0-9a-f]{64}$/u;

test("image: the reviewed file approves no image or exactly one, by digest", () => {
  const lines = readFileSync(
    repoFile("scripts/production/recovery-image.txt"),
    "utf8"
  )
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));
  assert.ok(lines.length <= 1, lines.join(", "));
  for (const line of lines) assert.match(line, APPROVED_IMAGE);
});
