import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// The hand-run core backup and the nightly dumps are both kept: newest means the newer
// of the two, never the core set just because its marker exists (#3403).
const HOUR = 1 / 24;

// Both backup jobs have uploaded only encrypted dumps since #2356.
const PLAIN = { suffix: "", content: "x" };

// The last unencrypted nightly dump is from 12 December 2026 and the last hand-run core
// set that can be is from 13 December; both expire after 30 days.
const daysSince = (iso) => (Date.now() - Date.parse(iso)) / DAY_MS;

const databaseRun = (run) =>
  run.argv.find((a) => a[0] === "run" && a.includes("POSTGRES_PASSWORD"));

const valuesOf = (command, flag) =>
  command.filter((_, index) => command[index - 1] === flag);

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

export {
  API,
  apiRunCommand,
  DATABASES,
  DAY_MS,
  DOMAINS,
  databaseRun,
  daysSince,
  drillRun,
  fail,
  HEADS,
  HOUR,
  NEXT_IMAGE,
  PLAIN,
  python,
  REHEARSE,
  rehearsalStart,
  rehearse,
  removedApi,
  removedDatabase,
  removedNetwork,
  SEALED,
  valuesOf,
  writeCore,
  writeDay,
};
