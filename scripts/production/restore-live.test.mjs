// Runs the real restore-live.sh and restore-live-send.sh with a stand-in for docker that
// keeps containers and volumes as files: refusals, the order of the steps, what a stop
// halfway leaves behind, and that nothing ever writes into or deletes the old volume.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SECRET = "secret-marker-must-not-leak";
const ROW_DATA = "row-data-must-not-leak";
const OLD = "grenmet_pgdata";
const DATABASES = {
  app_prod: "app",
  wxwatch: "wxwatch",
  wxproducts: "wxproducts",
  eregister: "eregister",
  janitorial: "janitorial",
  transport: "transport",
  gms_cms: "gms_cms",
};
const USAGE = /usage: scripts\/production\/restore-live\.sh/u;
const NOTHING_CHANGED = /Nothing was changed/u;
const RUN_AS_DEPLOY_ACCOUNT = /Run this as the account that runs the deploys/u;
const UPGRADE_UNFINISHED = /unfinished PostgreSQL upgrade/u;
const PASSED = /^PASSED: seven databases/mu;
const RUN_STOP_FIRST = /Run stop first/u;
const ROWS_DIFFER = /wxwatch: the number of rows differs from the dump/u;
const OWNER_DIFFERS = /eregister belongs to postgres, not to eregister/u;
const NO_REVISION = /transport has no migration revision/u;
const NOT_ONE_RUN = /not of one backup run: they are 45 minutes apart/u;
const NOT_OURS = /was not made by this script/u;
const NO_CHECKED_COPY = /no copy that passed its checks/u;
const NEEDS_CONSENT = /run back with --accept-data-loss\. Nothing was changed/u;
const STOPPING_PHASE = /^phase=stopping$/mu;
const STOPPED_PHASE = /^phase=stopped$/mu;
const RESTORE_RUN_PATH = /^run=(.+)$/mu;
const STOP_TIME = /^stop_time=(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)$/mu;
const MADE = /^ {2}wxwatch: made 2026-12-24 02:00:05 UTC$/mu;
const NOT_COUNTED =
  /^ {2}eRegister hours for WIS2 \(eregister_send\): could not be counted/mu;
const WAITING = /^ {4}waiting \S+ "[^"]+" "([^"]+)"/gmu;
const SPACES = /\s+/gu;
const NO_WAY_BACK = /nothing to go back from/u;
const NO_DEPLOY_NEEDED = /No deploy is needed/u;
const NOT_DEPLOYED_YET = /That deploy has not run yet/u;
const NEW_VOLUME = /^grenmet_pgdata_r\d{8}t\d{6}$/u;
const EXACTLY_ONE = /exactly one is needed/u;
const NOT_ARRIVED = /FAILED: app_prod did not arrive/u;
const SENT = /^SENT: seven dumps/mu;
const ROLE_WITHOUT_LOGIN = /WARNING: .*no login.*grenmet_monitor/u;
const UNEXPECTED =
  /^STOPPED: the step restore ended unexpectedly \(restore-live\.sh, line \d+, exit code 1\)\..*Run the same command again, or go back/mu;
const STOPPED_LINE = /^STOPPED: /gmu;
const REMOVES = /^(rm|volume rm|network rm) /u;
const HELD_TOPICS = /topic IN \(([^)]+)\)/u;
const UPDATES = /^UPDATE [^;]+;/gmu;
const RUN_DEPLOY = /NEXT, by the owner: run the deploy/u;
const BY_HAND = /delet/iu;
const PITR = /Point-in-time recovery is on/u;

const DOCKER_STUB = `#!/bin/bash
state=$TEST_STATE
args="$*"
printf 'docker %s\\n' "$args" >> "$state/log"
created() { if [[ "$1" == wxwatch && -n "$TEST_OTHER_RUN" ]]; then echo "2026-12-24 02:45:05 UTC"; else echo "2026-12-24 02:00:05 UTC"; fi; }
owner() { case "$1" in app_prod) echo app ;; *) echo "$1" ;; esac; }
last=\${args##* }
case "$args" in
  "version "*) echo 29 ;;
  "info "*) echo / ;;
  "ps -aq --filter label=com.docker.compose.project=grenmet --filter label=com.docker.compose.service=db") cat "$state/db" 2>/dev/null ;;
  "ps -aq --filter label=gd.barrels.live-restore="*) cat "$state/copy" 2>/dev/null ;;
  "ps --filter label=com.docker.compose.project=grenmet "*) printf 'c-api api\\nc-worker worker\\nc-redis redis\\nc-proxy proxy\\nc-sock traefik-socket-proxy\\nc-db db\\n' ;;
  "inspect --format {{range .Mounts}}"*) echo "$(cat "$state/mounted") /var/lib/postgresql/data" ;;
  "inspect --format {{.Config.Image}} "*) echo "$TEST_IMAGE" ;;
  "inspect --format {{.HostConfig.RestartPolicy"*c-worker) echo on-failure:3 ;;
  "inspect --format {{.HostConfig.RestartPolicy"*) echo always ;;
  "inspect --format {{.State.ExitCode}}"*) echo "\${TEST_COPY_EXIT:-0}" ;;
  "inspect --format {{.State.Status}}"*) echo running ;;
  "inspect --format {{range .Config.Env}}"*) printf 'PATH=/bin\\nUNRELATED=x\\nPOSTGRES_USER=app\\nPOSTGRES_PASSWORD=%s\\nCMS_DB_USER=gms_cms\\n' "$TEST_SECRET" ;;
  "volume inspect --format"*) cat "$state/volumes/$last" 2>/dev/null || exit 1 ;;
  "volume inspect "*) [[ -e "$state/volumes/$last" ]] || exit 1 ;;
  "volume create "*) printf grenmet > "$state/volumes/$last" ;;
  "volume rm "*) rm "$state/volumes/$last" ;;
  "run -d "*)
    [[ ! -e "$state/no-start" ]] || exit 1
    while (($# > 0)); do case "$1" in --env-file) cat "$2" > "$state/env-file" ;; --name) echo "$2" > "$state/copy" ;; esac; shift; done ;;
  "rm -f "*) rm -f "$state/copy" ;;
  "rm "*) rm -f "$state/db" ;;
  "update --restart=no "*) [[ -e "$PG_UPGRADE_DIR/production.in-progress" ]] && echo "marker is there" >> "$state/log" ;;
  "exec "*pg_isready*) ;;
  "exec "*" bash -c echo "*) printf 'app_prod app\\nwxwatch wxwatch\\nwxproducts wxproducts\\neregister eregister\\njanitorial janitorial\\ntransport transport\\ngms_cms gms_cms\\n' ;;
  "exec "*"printenv CMS_DB_USER") echo gms_cms ;;
  "exec "*"pg_restore --list "*)
    d=\${last##*/}; d=\${d%.dump}
    printf ';\\n; Archive created at %s\\n;     dbname: %s\\n;\\n215; 1259 1 TABLE public user %s\\n300; 0 1 TABLE DATA public user %s\\n' "$(created "$d")" "$d" "$(owner "$d")" "$(owner "$d")" ;;
  "exec "*"pg_restore -f - "*)
    printf 'ALTER TABLE public."user" OWNER TO %s;\\nCOPY public."user" (id) FROM stdin;\\n%s\\nGRANT ALL ON x TO invented;\\n\\\\.\\nGRANT SELECT ON TABLE public."user" TO grenmet_monitor;\\n' "$(owner "$last")" "$TEST_ROW" ;;
  "exec "*"pg_restore -U "*)
    if [[ "$last" == "$TEST_RESTORE_FAILS" ]]; then echo "pg_restore: error: no space"; echo "COPY user, line 1: $TEST_ROW"; exit 1; fi ;;
  "start "*) [[ -z "$TEST_START_FAILS" ]] || exit 1 ;;
  "stop --time 60 "*) [[ -z "$TEST_STOP_FAILS" ]] || exit 1 ;;
  "exec c-db "*pg_dumpall*) [[ -z "$TEST_ROLE_GONE" ]] || exit 0; printf 'CREATE ROLE app;\\nCREATE ROLE grenmet_monitor;\\nALTER ROLE grenmet_monitor WITH LOGIN PASSWORD %s;\\n' "'$TEST_SECRET'" ;;
  "exec -i "*"-d postgres")
    cat > "$state/input"
    grep -q getenv "$state/input" || cp "$state/input" "$state/roles-copied" ;;
  "exec -i "*) cat > /dev/null ;;
  "exec "*"rolname FROM pg_roles"*)
    [[ -z "$TEST_ROLES_FAIL" || "$args" == "exec c-db "* ]] || exit 1
    if [[ "$args" == "exec c-db "* ]]; then printf 'app\\ngrenmet_monitor\\n'; else [[ -s "$state/roles-copied" ]] && echo grenmet_monitor; printf 'app\\napp_runtime\\nwxwatch\\nwxproducts\\neregister\\njanitorial\\ntransport\\ngms_cms\\n'; fi ;;
  "exec "*query_to_xml*)
    d=\${args##* sh }; d=\${d%% *}
    if [[ "$args" != "exec c-db "* && "$d" == "$TEST_ROWS_LOST" ]]; then printf 'public.user\\t1\\n'; else printf 'public.user\\t2\\n'; fi ;;
  "exec "*c.relowner*) d=\${args##* sh }; echo "public.user $(owner "\${d%% *}")" ;;
  "exec "*datdba*) d=\${args##*datname = \\'}; d=\${d%\\'}; if [[ "$d" == "$TEST_WRONG_OWNER" ]]; then echo postgres; else owner "$d"; fi ;;
  "exec "*"relname ~"*) d=\${args##* sh }; [[ "\${d%% *}" == gms_cms || "\${d%% *}" == "$TEST_NO_REVISION" ]] || echo public.alembic_version ;;
  "exec "*string_agg*) echo head1 ;;
  "exec "*to_regclass*) echo t ;;
  "exec "*"FROM platform.outbox WHERE"*) printf 'email.deliver\\t3\\nsocial.post.facebook\\t1\\n' ;;
  "exec "*"FROM public.eregister_send WHERE"*) [[ -z "$TEST_COUNT_FAILS" ]] || exit 1 ;;
  "exec "*"FROM cap.job_event WHERE"*) printf 'publish.email\\t2\\n' ;;
esac
exit 0
`;

function world(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "restore-live-"));
  const state = join(root, "state");
  for (const dir of [
    "bin",
    "state/volumes",
    "work",
    "locks",
    "dumps",
    "home",
    "repo/scripts/production",
    "repo/infra/postgres",
    "deploy/grenmet/migrated",
  ])
    mkdirSync(join(root, dir), { recursive: true });
  const script = join(root, "repo/scripts/production/restore-live.sh");
  copyFileSync(new URL("./restore-live.sh", import.meta.url), script);
  writeFileSync(join(root, "bin/docker"), DOCKER_STUB, { mode: 0o700 });
  writeFileSync(
    join(root, "bin/ps"),
    `#!/bin/bash\necho "\${TEST_RUNNER-$(id -un)}"\n`,
    { mode: 0o700 }
  );
  writeFileSync(join(root, "deploy/grenmet/migrated/prestart"), "key");
  writeFileSync(join(state, "db"), "c-db\n");
  writeFileSync(join(state, "mounted"), OLD);
  writeFileSync(join(state, "volumes", OLD), "");
  writeFileSync(join(state, "log"), "");
  for (const database of Object.keys(DATABASES))
    writeFileSync(join(root, "dumps", `${database}.dump`), "PGDMP-data");
  const file = (name) => join(root, "work", `production.${name}`);
  return {
    root,
    file,
    marker: () =>
      existsSync(file("in-progress"))
        ? readFileSync(file("in-progress"), "utf8")
        : "",
    pin: () => readFileSync(file("restored-volume"), "utf8"),
    volumes: () => readdirSync(join(state, "volumes")),
    log: () => readFileSync(join(state, "log"), "utf8"),
    state: (name) => join(state, name),
    run(step, args = [], env = {}) {
      return spawnSync(
        "bash",
        [
          script,
          step,
          "--environment",
          "production",
          "--confirm",
          "production",
          ...args,
        ],
        {
          encoding: "utf8",
          timeout: 30_000,
          env: {
            ...process.env,
            PATH: `${join(root, "bin")}:${process.env.PATH}`,
            HOME: join(root, "home"),
            PG_UPGRADE_DIR: join(root, "work"),
            CORE_LOCK_DIR: join(root, "locks"),
            DEPLOY_STATE_DIR: join(root, "deploy"),
            RESTORE_LIVE_MIN_FREE_GB: "0",
            RESTORE_LIVE_POLL_SECONDS: "0",
            TEST_STATE: state,
            TEST_SECRET: SECRET,
            TEST_ROW: ROW_DATA,
            TEST_IMAGE: `postgres:17@sha256:${"1".repeat(64)}`,
            ...extra,
            ...env,
          },
        }
      );
    },
    restore(env = {}) {
      return this.run("restore", ["--dumps", join(root, "dumps")], env);
    },
  };
}

/** Every call that would change, start on or delete the old volume. */
function assertOldVolumeUntouched(place) {
  const bad = place
    .log()
    .split("\n")
    .filter(
      (line) =>
        line === `docker volume rm ${OLD}` || line.includes(`-v ${OLD}:`)
    );
  assert.deepEqual(bad, []);
  assert.ok(place.volumes().includes(OLD));
}
function assertNoLeak(...results) {
  for (const { stdout, stderr } of results)
    for (const text of [SECRET, ROW_DATA])
      assert.ok(!(stdout + stderr).includes(text), "secret or row in output");
}
function withWorld(name, body, extra) {
  test(name, () => {
    const place = world(extra);
    try {
      body(place);
    } finally {
      rmSync(place.root, { recursive: true, force: true });
    }
  });
}

withWorld("wrong arguments are refused before Docker is called", (place) => {
  for (const args of [
    [],
    ["everything"],
    ["stop"],
    ["stop", "--environment", "production"],
    ["stop", "--environment", "production", "--confirm", "staging"],
    ["stop", "--environment", "dev", "--confirm", "dev"],
    [
      "stop",
      "--environment",
      "production",
      "--confirm",
      "production",
      "--dumps",
      "/x",
    ],
    [
      "switch",
      "--environment",
      "production",
      "--confirm",
      "production",
      "--accept-data-loss",
    ],
  ]) {
    const result = spawnSync(
      "bash",
      [fileURLToPath(new URL("./restore-live.sh", import.meta.url)), ...args],
      { encoding: "utf8" }
    );
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, USAGE);
  }
  // A rehearsal never falls back to the directories of a real server.
  const rehearsal = spawnSync(
    "bash",
    [
      fileURLToPath(new URL("./restore-live.sh", import.meta.url)),
      "stop",
      "--environment",
      "rehearsal",
      "--confirm",
      "rehearsal",
    ],
    { encoding: "utf8", env: { PATH: process.env.PATH } }
  );
  assert.notEqual(rehearsal.status, 0);
  assert.equal(place.log(), "");
});

withWorld("only the account that runs the deploys may run it", (place) => {
  for (const runner of ["somebody", "", "one\ntwo"]) {
    const result = place.run("stop", [], { TEST_RUNNER: runner });
    assert.equal(result.status, 1);
    assert.match(result.stderr, RUN_AS_DEPLOY_ACCOUNT);
  }
  assert.equal(place.log(), "");
});

withWorld(
  "an unfinished PostgreSQL upgrade or a recovery image stops it",
  (place) => {
    const walg = place.run("stop", [], {
      TEST_IMAGE: `ghcr.io/barrels-grenada/postgres-walg@sha256:${"1".repeat(64)}`,
    });
    assert.equal(walg.status, 1);
    assert.match(walg.stderr, PITR);
    writeFileSync(
      place.file("in-progress"),
      "phase=switched\nvolume=grenmet_pgdata18\n"
    );
    for (const step of ["stop", "switch", "back"]) {
      const result = place.run(step);
      assert.equal(result.status, 1);
      assert.match(result.stderr, UPGRADE_UNFINISHED);
      assert.match(result.stderr, NOTHING_CHANGED);
    }
    assert.ok(!place.log().includes("docker stop"));
  }
);

withWorld("restore, switch and the deploy that must follow", (place) => {
  assert.match(place.restore().stderr, RUN_STOP_FIRST);
  assert.match(place.run("switch").stderr, NO_CHECKED_COPY);

  const stop = place.run("stop");
  assert.equal(stop.status, 0, stop.stderr);
  // The marker first; then no restart, then the stop; db, redis and the proxy stay.
  const stopped = place.log().split("\n");
  assert.ok(stopped.includes("marker is there"));
  assert.ok(stopped.includes("docker stop --time 60 c-api c-worker"));
  assert.ok(!place.log().includes("--restart=no c-db"));

  const restore = place.restore();
  assert.equal(restore.status, 0, restore.stderr);
  assert.match(restore.stdout, PASSED);
  assert.match(restore.stdout, MADE);
  // Due when the site stopped, not when somebody looks: the later ones still go out.
  const [, stopTime] = restore.stdout.match(STOP_TIME);
  assert.ok(place.log().includes(`next_attempt_at <= '${stopTime}'`));
  assert.ok(restore.stdout.includes(`-v stop_time="${stopTime}"`));
  // What would go out again, by kind; also what is not mail.
  for (const line of [
    "messages (platform.outbox), email.deliver: 3",
    "messages (platform.outbox), social.post.facebook: 1",
    "mail (outbound_email): 0",
    "mail (notification_delivery): 0",
    "warnings (cap.job_event), publish.email: 2",
    "eRegister hours for WIS2 (eregister_send): 0",
    "social posts (content_distribution_delivery): 0",
  ])
    assert.ok(restore.stdout.includes(`  ${line}\n`), line);
  const [copy] = place.volumes().filter((name) => name !== OLD);
  assert.match(copy, NEW_VOLUME);
  const log = place.log();
  assert.ok(log.includes("--network none"));
  // Owners come from the dumps.
  assert.ok(!log.includes("--no-owner"));
  // Provisioned before the restore and again after it, as the deploy will.
  assert.ok(
    log.indexOf("init-databases.sh") < log.indexOf("pg_restore -U") &&
      log.lastIndexOf("init-databases.sh") > log.lastIndexOf("pg_restore -U")
  );
  const env = readFileSync(place.state("env-file"), "utf8");
  assert.ok(env.includes(SECRET) && !env.includes("UNRELATED"));
  const roles = readFileSync(place.state("roles-copied"), "utf8");
  assert.ok(roles.includes("CREATE ROLE grenmet_monitor"));
  assert.ok(!roles.includes("CREATE ROLE app;"));
  // Text inside a row is not a grant.
  assert.ok(!(log + restore.stdout).includes("invented"));

  const pinless = existsSync(place.file("restored-volume"));
  assert.equal(pinless, false);
  const result = place.run("switch");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`CORE_PGDATA_VOLUME = ${copy}`));
  assert.ok(place.pin().includes(`volume=${copy}\nprevious=${OLD}\n`));
  assert.equal(place.marker(), "");
  assert.ok(!existsSync(place.state("db")), "the db container is gone");
  assert.ok(!existsSync(join(place.root, "deploy/grenmet/migrated")));
  assert.ok(
    place.log().includes("docker update --restart=on-failure:3 c-worker")
  );
  assert.match(place.run("status").stdout, NOT_DEPLOYED_YET);
  assertOldVolumeUntouched(place);
  assertNoLeak(stop, restore, result);
});

for (const [name, env, message] of [
  ["a lost row", { TEST_ROWS_LOST: "wxwatch" }, ROWS_DIFFER],
  ["a wrong owner", { TEST_WRONG_OWNER: "eregister" }, OWNER_DIFFERS],
  ["a missing revision", { TEST_NO_REVISION: "transport" }, NO_REVISION],
  ["dumps of two runs", { TEST_OTHER_RUN: "1" }, NOT_ONE_RUN],
  ["a failed restore", { TEST_RESTORE_FAILS: "janitorial" }, /no space/u],
])
  withWorld(`${name} stops it, and the next attempt starts clean`, (place) => {
    place.run("stop");
    const failed = place.restore(env);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, message);
    assertNoLeak(failed);
    assert.ok(place.marker().includes("phase=restoring"));
    assert.match(place.run("switch").stderr, NO_CHECKED_COPY);
    const again = place.restore();
    assert.equal(again.status, 0, again.stderr);
    assert.equal(place.volumes().length, 2, "only the old and the new volume");
    assertOldVolumeUntouched(place);
  });

withWorld(
  "a role that the live server no longer has gets no login",
  (place) => {
    place.run("stop");
    const result = place.restore({ TEST_ROLE_GONE: "1" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, ROLE_WITHOUT_LOGIN);
    assert.ok(place.log().includes('CREATE ROLE "grenmet_monitor" NOLOGIN'));
  }
);

withWorld(
  "after a back that stopped halfway no switch is accepted",
  (place) => {
    place.run("stop");
    place.restore();
    assert.equal(place.run("back", [], { TEST_START_FAILS: "1" }).status, 1);
    assert.match(place.run("switch").stderr, NO_CHECKED_COPY);
    assert.equal(place.run("back").status, 0);
  }
);

withWorld("a missing or encrypted dump is refused", (place) => {
  place.run("stop");
  const dump = join(place.root, "dumps/transport.dump");
  writeFileSync(dump, "age-encryption.org/v1\n");
  assert.equal(place.restore().status, 1);
  rmSync(dump);
  assert.equal(place.restore().status, 1);
  assert.ok(!place.log().includes("pg_restore -U"));
});

withWorld(
  "a volume that this script did not make is never removed",
  (place) => {
    place.run("stop");
    writeFileSync(place.state("volumes/other"), "");
    writeFileSync(
      place.file("in-progress"),
      place.marker().replace("\nvolume=\n", "\nvolume=other\n")
    );
    assert.match(place.restore().stderr, NOT_OURS);
    assert.ok(place.volumes().includes("other"));
  }
);

withWorld("a completed stop keeps its cutoff even if repeated", (place) => {
  place.run("stop");
  const run = readdirSync(join(place.root, "work")).find((name) =>
    name.startsWith("live-restore-")
  );
  const file = join(place.root, "work", run, "stop-time");
  writeFileSync(file, "2026-12-24 01:02:03\n");
  assert.equal(place.run("stop", [], { TEST_STOP_FAILS: "1" }).status, 1);
  assert.match(place.marker(), STOPPING_PHASE);
  assert.equal(place.restore().status, 1);
  assert.equal(place.run("stop").status, 0);
  assert.ok(place.restore().stdout.includes("stop_time=2026-12-24 01:02:03"));
});

withWorld(
  "an interrupted stop records its cutoff when it finishes",
  (place) => {
    assert.equal(place.run("stop", [], { TEST_STOP_FAILS: "1" }).status, 1);
    assert.match(place.marker(), STOPPING_PHASE);
    const run = place.marker().match(RESTORE_RUN_PATH)?.[1];
    assert.ok(run);
    const file = join(run, "stop-time");
    const started = join(run, "stop-started");
    assert.ok(readFileSync(started, "utf8").trim());
    writeFileSync(started, "2026-12-24 01:00:00\n");
    const abandonedCutoff = "2026-12-24 01:02:03";
    writeFileSync(file, `${abandonedCutoff}\n`);

    const resumed = place.run("stop");
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(place.marker(), STOPPED_PHASE);
    const cutoff = readFileSync(file, "utf8").trim();
    assert.notEqual(cutoff, abandonedCutoff);

    const restored = place.restore();
    assert.equal(restored.status, 0, restored.stderr);
    assert.ok(restored.stdout.includes(`stop_time=${cutoff}`));
    assert.ok(restored.stdout.includes("interrupted stop"));
    assert.ok(restored.stdout.includes("stop_started=2026-12-24 01:00:00"));
    assert.ok(restored.stdout.includes(`stop_resumed=${cutoff}`));
    assert.ok(place.log().includes(`next_attempt_at <= '${cutoff}'`));
  }
);

withWorld("a legacy interrupted stop flags an unknown start", (place) => {
  assert.equal(place.run("stop", [], { TEST_STOP_FAILS: "1" }).status, 1);
  const run = place.marker().match(RESTORE_RUN_PATH)?.[1];
  assert.ok(run);
  writeFileSync(join(run, "stop-started"), "");
  assert.equal(place.run("stop").status, 0);
  const restored = place.restore();
  assert.equal(restored.status, 0, restored.stderr);
  assert.ok(restored.stdout.includes("stop_started=unknown"));
  assert.ok(restored.stdout.includes("stop_resumed="));
});

withWorld("a count that fails does not stop a good restore", (place) => {
  place.run("stop");
  const result = place.restore({ TEST_COUNT_FAILS: "1" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, NOT_COUNTED);
  assert.match(result.stdout, PASSED);
});

withWorld("back leaves a volume that is not ours, and goes on", (place) => {
  place.run("stop");
  writeFileSync(place.state("volumes/other"), "");
  writeFileSync(
    place.file("in-progress"),
    place.marker().replace("\nvolume=\n", "\nvolume=other\n")
  );
  const result = place.run("back");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, NOT_OURS);
  assert.match(result.stdout, NO_DEPLOY_NEEDED);
  assert.ok(place.volumes().includes("other"));
});

withWorld("back before the switch starts the services again", (place) => {
  place.run("stop");
  place.restore({ TEST_ROWS_LOST: "wxwatch" });
  const result = place.run("back");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, NO_DEPLOY_NEEDED);
  assert.ok(place.log().includes("docker start c-api c-worker"));
  assert.deepEqual(place.volumes(), [OLD]);
  assert.equal(place.marker(), "");
  assert.match(place.run("back").stderr, NO_WAY_BACK);
});

withWorld(
  "back after the switch, and after the deploy only with consent",
  (place) => {
    place.run("stop");
    place.restore();
    place.run("switch");
    const [copy] = place.volumes().filter((name) => name !== OLD);
    // Without a db container nobody can tell whether a deploy ran.
    const unknown = place.run("back");
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, NEEDS_CONSENT);
    assert.equal(place.marker(), "");
    // The deploy ran.
    writeFileSync(place.state("db"), "c-db\n");
    writeFileSync(place.state("mounted"), copy);
    const refused = place.run("back");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, NEEDS_CONSENT);
    assert.ok(existsSync(place.state("db")));
    const result = place.run("back", ["--accept-data-loss"]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      place.pin().includes(`volume=${OLD}\nprevious=${copy}\nstate=back`)
    );
    assert.ok(place.volumes().includes(copy), "the restored copy is kept");
    assert.match(place.run("back").stderr, NO_WAY_BACK);
    assertOldVolumeUntouched(place);
  }
);

withWorld("a copy that did not close cleanly is never switched to", (place) => {
  place.run("stop");
  place.restore();
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(place.run("switch", [], { TEST_COPY_EXIT: "137" }).status, 1);
    assert.ok(existsSync(place.state("db")));
    assert.ok(!existsSync(place.file("restored-volume")));
  }
  // The way that the message names still needs no deploy.
  const back = place.run("back");
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, NO_DEPLOY_NEEDED);
  assert.equal(place.run("stop").status, 0);
});

withWorld("a stop that nothing foresaw still says what to do", (place) => {
  place.run("stop");
  writeFileSync(place.state("no-start"), "");
  const direct = place.restore();
  rmSync(place.state("no-start"));
  // Inside a function that is called for its output.
  const nested = place.restore({ TEST_ROLES_FAIL: "1" });
  for (const result of [direct, nested]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, UNEXPECTED);
    assert.equal(result.stderr.match(STOPPED_LINE).length, 1);
  }
  assertNoLeak(direct, nested);
  // A stop with its own message does not get a second one.
  const known = place.run("switch");
  assert.equal(known.stderr.match(STOPPED_LINE).length, 1);
  assert.equal(place.restore().status, 0);
});

for (const [name, prepare, env, tries] of [
  ["the db container is gone", (p) => rmSync(p.state("db")), {}, 1],
  ["the services never start", () => undefined, { TEST_START_FAILS: "1" }, 2],
])
  withWorld(`back frees the way for a deploy when ${name}`, (place) => {
    place.run("stop");
    prepare(place);
    let result;
    for (let i = 1; i <= tries; i++) {
      result = place.run("back", [], env);
      assert.equal(result.status, i === tries ? 0 : 1, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, BY_HAND);
    }
    assert.match(result.stdout, RUN_DEPLOY);
    assert.equal(place.marker(), "");
    // The restart settings are back before the marker goes.
    assert.ok(place.log().includes("docker update --restart=always c-api"));
    assertOldVolumeUntouched(place);
  });

const PAGE = readFileSync(
  new URL("../../docs/operations/restore-live.md", import.meta.url),
  "utf8"
);
test("the page holds back only topics that the API has, and dates every change", () => {
  const [, list] = PAGE.match(HELD_TOPICS);
  for (const topic of list.split(",").map((name) => name.trim().slice(1, -1))) {
    const found = spawnSync(
      "grep",
      [
        "-rqF",
        "--include=*.py",
        `"${topic}"`,
        fileURLToPath(new URL("../../apps/api/fastapi/src", import.meta.url)),
      ],
      { encoding: "utf8" }
    );
    assert.equal(found.status, 0, topic);
  }
  // The numbers and the statements must be about the same rows.
  const page = PAGE.replaceAll(SPACES, " ");
  const script = readFileSync(
    new URL("./restore-live.sh", import.meta.url),
    "utf8"
  );
  const conditions = [...script.matchAll(WAITING)];
  assert.equal(conditions.length, 6);
  for (const [, condition] of conditions)
    assert.ok(
      page.includes(condition.replaceAll("'$stop_time'", ":'stop_time'")),
      condition
    );
  // outbound_email is the one table without the column.
  for (const [update] of PAGE.matchAll(UPDATES))
    assert.ok(
      update.includes("updated_at = now()") ||
        update.startsWith("UPDATE public.outbound_email"),
      update
    );
});

test("clean of the rehearsal removes only what the rehearsal made", () => {
  const root = mkdtempSync(join(tmpdir(), "restore-live-clean-"));
  try {
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, "bin/docker"),
      `#!/bin/bash
echo "$*" >> "${root}/log"
case "$*" in
  "ps -a "*) printf 'grenmet-rehearsal-db-1\\ngrenmet-rehearsal-of-somebody\\n' ;;
  "volume ls "*) printf 'grenmet-rehearsal_pgdata_r1\\ngrenmet-rehearsal-old\\n' ;;
  "network ls "*) echo grenmet-rehearsal_default ;;
  "container inspect "*db-1 | "network inspect "*) echo "grenmet-rehearsal " ;;
  "volume inspect "*_r1) echo " grenmet-rehearsal" ;;
  *" inspect "*) echo "another " ;;
esac
`,
      { mode: 0o700 }
    );
    const result = spawnSync(
      "bash",
      [
        fileURLToPath(new URL("./restore-live-rehearsal.sh", import.meta.url)),
        "clean",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          REHEARSAL_BESIDE_A_RUNNER: "1",
        },
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const removed = readFileSync(join(root, "log"), "utf8")
      .split("\n")
      .filter((line) => REMOVES.test(line));
    assert.deepEqual(removed, [
      "rm -f grenmet-rehearsal-db-1",
      "volume rm grenmet-rehearsal_pgdata_r1",
      "network rm grenmet-rehearsal_default",
    ]);
    for (const left of [
      "container grenmet-rehearsal-of-somebody",
      "volume grenmet-rehearsal-old",
    ])
      assert.ok(
        result.stdout.includes(`Left alone, not made by the rehearsal: ${left}`)
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── The owner's side ────────────────────────────────────────────────────────────────
function send(prepare = () => undefined, env = {}) {
  const root = mkdtempSync(join(tmpdir(), "restore-live-send-"));
  try {
    for (const dir of ["bin", "in", "server"]) mkdirSync(join(root, dir));
    // The stand-in for age passes the file on and can fail at its end.
    writeFileSync(
      join(root, "bin/age"),
      `#!/bin/bash\ncat "\${@: -1}"\n[[ "\${@: -1}" != *"$TEST_BROKEN"* || -z "$TEST_BROKEN" ]]\n`
    );
    writeFileSync(
      join(root, "bin/ssh"),
      `#!/bin/bash\ncd "${join(root, "server")}" && shift && exec bash -c "$*"\n`
    );
    for (const tool of ["age", "ssh"])
      chmodSync(join(root, "bin", tool), 0o700);
    writeFileSync(join(root, "key"), SECRET);
    for (const [i, database] of Object.keys(DATABASES).entries())
      writeFileSync(
        join(root, "in", `${database}_20261224_02000${i}.dump.age`),
        database
      );
    prepare(join(root, "in"));
    const result = spawnSync(
      "bash",
      [
        fileURLToPath(new URL("./restore-live-send.sh", import.meta.url)),
        join(root, "in"),
        join(root, "key"),
        "me@server",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          TEST_BROKEN: "",
          ...env,
        },
      }
    );
    const arrived = join(root, "server/live-restore-in");
    return {
      ...result,
      arrived: existsSync(arrived) ? readdirSync(arrived).sort() : [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("sending puts the seven dumps on the server", () => {
  const result = send();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, SENT);
  assert.deepEqual(
    result.arrived,
    Object.keys(DATABASES)
      .map((name) => `${name}.dump`)
      .sort()
  );
  assertNoLeak(result);
});

test("a dump that is cut off never arrives under its real name", () => {
  const result = send(undefined, { TEST_BROKEN: "app_prod" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, NOT_ARRIVED);
  assert.deepEqual(result.arrived, ["app_prod.partial"]);
});

test("a missing file, or two of one database, is refused before anything is sent", () => {
  for (const prepare of [
    (folder) => rmSync(join(folder, "transport_20261224_020005.dump.age")),
    (folder) =>
      writeFileSync(join(folder, "transport_20261223_140005.dump.age"), "x"),
  ]) {
    const result = send(prepare);
    assert.equal(result.status, 1);
    assert.match(result.stderr, EXACTLY_ONE);
    assert.deepEqual(result.arrived, []);
  }
});
