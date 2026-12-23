// Tests for scripts/agents/heavy (#2411): first come first served, dead tickets
// skipped, holders named. Every test uses its own temp HEAVY_LOCK_DIR.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const heavy = join(here, "heavy");
const install = join(here, "install-heavy.sh");

const RAN = /ran/u;
const NONE_AHEAD = /0 ahead of you/u;
const NAMES_THE_HOLDER = /slot 1: held by pid \d+, running \d+m, sleep 2\.5/u;
const LONG_HOLDER_ONE_WAITS = /a holder has run over \d+ minutes while 1 wait/u;
const ONE_AHEAD = /1 ahead of you/u;
const AFTER = /after/u;
const OK = /ok/u;
const REFUSED = /refused/u;
const NONE_AHEAD_TWO_WAIT = /0 ahead of you, 2 waiting/u;
const ONE_AHEAD_TWO_WAIT = /1 ahead of you, 2 waiting/u;
const OVER_MINUTES = /over \d+ minutes/u;
const HEAVY_REFUSED = /heavy: refused/u;
const SAYS_WHAT_TO_DO = /foreground|output file/u;
const NOT_A_CHILD = /not a child of the caller/u;
const SLOTS_FILE = /~\/\.config\/heavy\/slots/u;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function env(dir, extra = {}) {
  return {
    ...process.env,
    HOME: dir, // the slots file of this machine must not decide a test
    HEAVY_LOCK_DIR: dir,
    HEAVY_SLOTS: "1",
    HEAVY_MIN_MB: "0",
    HEAVY_POLL_SECONDS: "0.1",
    HEAVY_NOTE_SECONDS: "1",
    HEAVY_INSIDE: "",
    ...extra,
  };
}

function run(dir, args, extra) {
  const child = spawn(heavy, args, {
    env: env(dir, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = { stdout: "", stderr: "", done: null };
  child.stdout.on("data", (d) => {
    out.stdout += d;
  });
  child.stderr.on("data", (d) => {
    out.stderr += d;
  });
  out.child = child;
  out.done = new Promise((r) => child.on("close", (code) => r(code)));
  return out;
}

test("waiters get the slot in arrival order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-fifo-"));
  const log = join(dir, "order.log");
  try {
    const holder = run(dir, ["sleep", "1.5"]);
    await sleep(500);
    const jobs = [];
    for (const name of ["a", "b", "c"]) {
      jobs.push(run(dir, ["bash", "-c", `echo ${name} >> ${log}`]));
      await sleep(150);
    }
    await holder.done;
    const codes = await Promise.all(jobs.map((j) => j.done));
    assert.deepEqual(codes, [0, 0, 0]);
    assert.equal(readFileSync(log, "utf8"), "a\nb\nc\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a ticket of a dead process is skipped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-dead-"));
  try {
    mkdirSync(join(dir, "queue"), { recursive: true });
    const dead = spawnSync("true").pid; // exited, so the pid is no longer live
    writeFileSync(join(dir, "queue", `000000000000-${dead}`), "");
    writeFileSync(join(dir, "queue.seq"), "5\n");
    const job = run(dir, ["echo", "ran"]);
    const code = await Promise.race([
      job.done,
      sleep(8000).then(() => "timeout"),
    ]);
    assert.equal(code, 0);
    assert.match(job.stdout, RAN);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("waiting notes name the holder and how many are ahead", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-notes-"));
  try {
    const holder = run(dir, ["sleep", "2.5"]);
    await sleep(500);
    const first = run(dir, ["echo", "one"], { HEAVY_LONG_SECONDS: "0" });
    await sleep(200);
    const second = run(dir, ["echo", "two"]);
    await Promise.all([holder.done, first.done, second.done]);
    assert.match(first.stderr, NONE_AHEAD);
    assert.match(first.stderr, NAMES_THE_HOLDER);
    assert.match(first.stderr, LONG_HOLDER_ONE_WAITS);
    assert.match(second.stderr, ONE_AHEAD);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the ticket is removed when a waiter is stopped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-stop-"));
  try {
    const holder = run(dir, ["sleep", "1.5"]);
    await sleep(400);
    const waiter = run(dir, ["echo", "never"]);
    await sleep(400);
    waiter.child.kill("SIGTERM"); // our own child, started by this test
    assert.equal(await waiter.done, 143);
    const left = spawnSync("ls", [join(dir, "queue")], {
      encoding: "utf8",
    }).stdout.trim();
    assert.equal(left, "");
    await holder.done;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install --check reports drift and install copies the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-install-"));
  const dest = join(dir, "bin", "heavy");
  const e = { ...process.env, HEAVY_INSTALL_PATH: dest };
  try {
    mkdirSync(join(dir, "bin"));
    writeFileSync(dest, "#!/bin/sh\n");
    assert.equal(spawnSync(install, ["--check"], { env: e }).status, 1);
    assert.equal(spawnSync(install, [], { env: e }).status, 0);
    assert.equal(spawnSync(install, ["--check"], { env: e }).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a SIGKILLed waiter does not block the queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-kill9-"));
  try {
    const holder = run(dir, ["sleep", "1.5"]);
    await sleep(400);
    const doomed = run(dir, ["echo", "never"]);
    await sleep(300);
    const next = run(dir, ["echo", "after"]);
    await sleep(200);
    doomed.child.kill("SIGKILL"); // our own child, started by this test
    await doomed.done;
    const code = await Promise.race([
      next.done,
      sleep(10_000).then(() => "timeout"),
    ]);
    assert.equal(code, 0);
    assert.match(next.stdout, AFTER);
    await holder.done;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stray ticket naming a live unrelated pid does not block the queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-stray-"));
  try {
    mkdirSync(join(dir, "queue"), { recursive: true });
    writeFileSync(join(dir, "queue", `000000000001-${process.pid}`), "");
    writeFileSync(join(dir, "queue", "junk"), "");
    const job = run(dir, ["echo", "ran"]);
    const code = await Promise.race([
      job.done,
      sleep(8000).then(() => "timeout"),
    ]);
    assert.equal(code, 0);
    assert.deepEqual(readdirSync(join(dir, "queue")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a head ticket older than HEAVY_MAX_SECONDS is treated as dead", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-old-"));
  try {
    mkdirSync(join(dir, "queue"), { recursive: true });
    const stale = join(dir, "queue", `000000000001-${process.pid}`);
    writeFileSync(stale, "");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(stale, old, old);
    const job = run(dir, ["echo", "ran"], { HEAVY_MAX_SECONDS: "60" });
    assert.equal(
      await Promise.race([job.done, sleep(8000).then(() => "timeout")]),
      0
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malicious values in shared files run nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-evil-"));
  const marker = join(dir, "pwned");
  const evil = `a[$(touch ${marker})]`;
  try {
    writeFileSync(join(dir, "queue.seq"), `${evil}\n`);
    const holder = run(dir, ["sleep", "2"]);
    await sleep(500);
    writeFileSync(
      join(dir, "slot-1.info"),
      `pid=${evil}\nsince=x\nsince_epoch=${evil}\ncmd=ls\nsince_epoch=1\n`
    );
    const job = run(dir, ["echo", "ok"], { HEAVY_LONG_SECONDS: "0" });
    await Promise.all([holder.done, job.done]);
    assert.equal(existsSync(marker), false);
    assert.match(job.stdout, OK);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("newlines in the command cannot forge info fields", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-nl-"));
  try {
    const holder = run(dir, [
      "bash",
      "-c",
      "sleep 1.2",
      "\nsince_epoch=1\rpid=1",
    ]);
    await sleep(400);
    const lines = readFileSync(join(dir, "slot-1.info"), "utf8").split("\n");
    assert.equal(lines.filter((l) => l.startsWith("since_epoch=")).length, 1);
    await holder.done;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a symlinked or foreign lock dir is refused", () => {
  const base = mkdtempSync(join(tmpdir(), "heavy-link-"));
  try {
    const real = join(base, "real");
    mkdirSync(real);
    symlinkSync(real, join(base, "link"));
    const r = spawnSync(heavy, ["echo", "ran"], {
      env: env(join(base, "link")),
      encoding: "utf8",
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, REFUSED);
    assert.doesNotMatch(r.stdout, RAN);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("ahead and waiting counts are right and a fresh holder is not called long", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-counts-"));
  try {
    const holder = run(dir, ["sleep", "3.5"]);
    await sleep(500);
    const a = run(dir, ["echo", "a"], { HEAVY_LONG_SECONDS: "100000" });
    await sleep(200);
    const b = run(dir, ["echo", "b"]);
    await Promise.all([holder.done, a.done, b.done]);
    assert.match(a.stderr, NONE_AHEAD_TWO_WAIT);
    assert.match(b.stderr, ONE_AHEAD_TWO_WAIT);
    assert.doesNotMatch(a.stderr, OVER_MINUTES);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// #2614: waits that can never end are refused before they take a slot.
function refused(args, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "heavy-refuse-"));
  try {
    return spawnSync(heavy, args, {
      env: env(dir, extra),
      encoding: "utf8",
      timeout: 10_000,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [name, args] of [
  ["tail --pid=1", ["tail", "--pid=1", "-f", "/dev/null"]],
  ["tail --pid 1", ["tail", "--pid", "1", "-f", "/dev/null"]],
  [
    "a pgrep lookup that falls back to PID 1",
    ["bash", "-c", "tail --pid=$(pgrep -o -x pytest || echo 1) -f /dev/null"],
  ],
  [
    "a bare '|| echo 1)' fallback",
    ["bash", "-c", "x=$(thing || echo 1) ; sleep 1"],
  ],
]) {
  test(`refuses ${name}`, () => {
    const done = refused(args);
    assert.equal(done.status, 2);
    assert.match(done.stderr, HEAVY_REFUSED);
    assert.match(done.stderr, SAYS_WHAT_TO_DO);
  });
}

test("refuses a --pid that is not a child of the caller", () => {
  const done = refused(["tail", `--pid=${process.ppid}`, "-f", "/dev/null"]);
  assert.equal(done.status, 2);
  assert.match(done.stderr, NOT_A_CHILD);
});

test("allows a --pid that is the caller's own child", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-child-"));
  try {
    const sleeper = spawn("sleep", ["0.5"], { stdio: "ignore" }); // our own child
    const job = run(dir, ["tail", `--pid=${sleeper.pid}`, "-f", "/dev/null"]);
    assert.equal(await job.done, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HEAVY_ALLOW_PID_WAIT lets a deliberate wait through", () => {
  const done = refused(["bash", "-c", "echo ok"], {
    HEAVY_ALLOW_PID_WAIT: "1",
  });
  assert.equal(done.status, 0);
});

// Slots: ~/.config/heavy/slots. HEAVY_SLOTS undefined = not in the environment.
const UNSET = { HEAVY_SLOTS: undefined };
const slotsPath = (home) => join(home, ".config", "heavy", "slots");
function machine(content) {
  const home = mkdtempSync(join(tmpdir(), "heavy-slots-"));
  mkdirSync(dirname(slotsPath(home)), { recursive: true });
  if (content !== undefined) writeFileSync(slotsPath(home), content);
  return home;
}
// Resolves true once the job started or, for "waits", says it waits for a slot.
async function reaches(job, what) {
  let over = false;
  job.done.then(() => {
    over = true;
  });
  const seen = () =>
    what === "starts"
      ? job.stdout.includes("started")
      : job.stderr.includes("waiting for a slot");
  while (!(seen() || over)) await sleep(20);
  return seen();
}
// Fills `count` slots with running jobs; the next job then has to wait, and its
// note lists every slot it knows. Everything ends when the release file appears.
async function assertSlots(home, count, extra, label) {
  const release = join(home, "release");
  const hold = [
    "bash",
    "-c",
    `echo started; until [ -e ${release} ]; do sleep 0.05; done`,
  ];
  const limit = { HEAVY_MAX_SECONDS: "20", ...extra };
  const jobs = [];
  try {
    for (let i = 0; i < count; i += 1) {
      jobs.push(run(home, hold, limit));
      assert.ok(
        await reaches(jobs[i], "starts"),
        `${label}: job ${i + 1} runs at once`
      );
    }
    const next = run(home, ["true"], limit);
    jobs.push(next);
    assert.ok(await reaches(next, "waits"), `${label}: one more job waits`);
    assert.ok(next.stderr.includes(`slot ${count}: held`), label);
    assert.ok(!next.stderr.includes(`slot ${count + 1}:`), label);
  } finally {
    writeFileSync(release, "");
    await Promise.all(jobs.map((job) => job.done));
    rmSync(home, { recursive: true, force: true });
  }
}

test("without HEAVY_SLOTS the machine's file sets how many jobs run at once", async () => {
  await assertSlots(machine("2\n"), 2, UNSET, "file with 2");
  await assertSlots(machine("2"), 2, { HEAVY_SLOTS: "" }, "empty variable");
});

test("no file, bad content or a link means one slot", async () => {
  await assertSlots(machine(), 1, UNSET, "no file");
  for (const bad of [
    "",
    "0",
    "5",
    "22",
    "-2",
    "2.0",
    "two",
    "2 3",
    "2\n3\n",
    "a[$(id)]",
    `4${"\n".repeat(63)}trash`,
    "2\r\n",
    "2\0",
    "2.",
    "2x",
  ])
    await assertSlots(machine(bad), 1, UNSET, `content ${JSON.stringify(bad)}`);
  const linked = machine();
  writeFileSync(join(linked, "elsewhere"), "2\n");
  symlinkSync(join(linked, "elsewhere"), slotsPath(linked));
  await assertSlots(linked, 1, UNSET, "link");
});

test("a slots file that cannot be used is reported in one line", () => {
  const said = (content) => {
    const home = machine(content);
    try {
      const { stderr } = spawnSync(heavy, ["true"], {
        encoding: "utf8",
        env: env(home, UNSET),
      });
      return stderr.split("\n").filter((line) => line.includes("config/heavy"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
  assert.equal(said("two").length, 1);
  assert.deepEqual(said("2\n"), []);
  assert.deepEqual(said(), []);
});

test("HEAVY_SLOTS wins, but never above the machine's number when the file exists", async () => {
  await assertSlots(
    machine("2\n"),
    1,
    { HEAVY_SLOTS: "1" },
    "lower than the file"
  );
  await assertSlots(
    machine("2\n"),
    2,
    { HEAVY_SLOTS: "4" },
    "higher than the file"
  );
  await assertSlots(machine("many"), 1, { HEAVY_SLOTS: "2" }, "bad file");
  await assertSlots(machine(), 2, { HEAVY_SLOTS: "2" }, "no file");
  await assertSlots(machine(), 1, { HEAVY_SLOTS: "x" }, "bad variable");
});

test("a job at the head of the line without HEAVY_SLOTS does not hold up the second slot", async () => {
  const home = machine("2\n");
  const release = join(home, "release");
  const until = (path) => [
    "bash",
    "-c",
    `echo started; until [ -e ${path} ]; do sleep 0.05; done`,
  ];
  const two = { HEAVY_MAX_SECONDS: "20", HEAVY_SLOTS: "2" };
  const first = run(home, until(release), two);
  const jobs = [first];
  try {
    assert.ok(await reaches(first, "starts"));
    const head = run(home, ["true"], { ...two, ...UNSET });
    jobs.push(head);
    // Under the old rule the head waits for slot 1; the job behind it then waits too.
    await Promise.race([head.done, reaches(head, "waits")]);
    const behind = run(home, ["echo", "started"], two);
    jobs.push(behind);
    assert.equal(await behind.done, 0);
    assert.equal(await head.done, 0);
    assert.equal(
      first.child.exitCode,
      null,
      "the first job still holds its slot"
    );
  } finally {
    writeFileSync(release, "");
    await Promise.all(jobs.map((job) => job.done));
    rmSync(home, { recursive: true, force: true });
  }
});

test("install says how to set the number of slots and never writes the file", () => {
  const home = machine();
  try {
    const e = {
      ...process.env,
      HEAVY_INSTALL_PATH: join(home, "bin", "heavy"),
      HOME: home,
    };
    const result = spawnSync(install, [], { env: e, encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, SLOTS_FILE);
    assert.equal(existsSync(slotsPath(home)), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
