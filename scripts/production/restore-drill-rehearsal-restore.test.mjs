import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  API,
  DOMAINS,
  databaseRun,
  drillRun,
  NEXT_IMAGE,
  python,
  REHEARSE,
  rehearsalStart,
  rehearse,
  removedDatabase,
  removedNetwork,
  valuesOf,
} from "./restore-drill-kit.mjs";

const LIVE_REHEARSAL_IMAGE =
  /^image=\$\{REHEARSAL_IMAGE:-(postgres:18@sha256:[0-9a-f]{64})\}$/mu;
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
  // The ordinary drill keeps its own list: 17 is no longer on it.
  const ordinary = drillRun({
    flags: ["--image", `postgres:17@sha256:${"7".repeat(64)}`],
  });
  assert.equal(ordinary.code, 2);
  assert.ok(ordinary.stderr.includes("--image must be one of"));
  assert.deepEqual(ordinary.argv, []);
  assert.ok(databaseRun(drillRun()).some((x) => x.startsWith("postgres:18@")));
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
