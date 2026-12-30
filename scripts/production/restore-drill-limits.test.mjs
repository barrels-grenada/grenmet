import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  API,
  apiRunCommand,
  DATABASES,
  databaseRun,
  daysSince,
  drillRun,
  fail,
  HOUR,
  PLAIN,
  python,
  removedDatabase,
  SEALED,
  valuesOf,
  writeCore,
  writeDay,
} from "./restore-drill-kit.mjs";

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

const TABLE_LINE_WORDS = /ter2|\u0665/u;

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
