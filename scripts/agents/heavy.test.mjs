// Tests for scripts/agents/heavy (#2411): first come first served, dead tickets
// skipped, holders named. Every test uses its own temp HEAVY_LOCK_DIR.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const heavy = join(here, "heavy");
const install = join(here, "install-heavy.sh");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function env(dir, extra = {}) {
  return {
    ...process.env,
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
  const child = spawn(heavy, args, { env: env(dir, extra), stdio: ["ignore", "pipe", "pipe"] });
  const out = { stdout: "", stderr: "", done: null };
  child.stdout.on("data", (d) => (out.stdout += d));
  child.stderr.on("data", (d) => (out.stderr += d));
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
    const code = await Promise.race([job.done, sleep(8000).then(() => "timeout")]);
    assert.equal(code, 0);
    assert.match(job.stdout, /ran/u);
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
    assert.match(first.stderr, /0 ahead of you/u);
    assert.match(first.stderr, /slot 1: held by pid \d+, running \d+m, sleep 2\.5/u);
    assert.match(first.stderr, /a holder has run over \d+ minutes while 1 wait/u);
    assert.match(second.stderr, /1 ahead of you/u);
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
    const left = spawnSync("ls", [join(dir, "queue")], { encoding: "utf8" }).stdout.trim();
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
    const code = await Promise.race([next.done, sleep(10_000).then(() => "timeout")]);
    assert.equal(code, 0);
    assert.match(next.stdout, /after/u);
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
    const code = await Promise.race([job.done, sleep(8000).then(() => "timeout")]);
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
    assert.equal(await Promise.race([job.done, sleep(8000).then(() => "timeout")]), 0);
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
      `pid=${evil}\nsince=x\nsince_epoch=${evil}\ncmd=ls\nsince_epoch=1\n`,
    );
    const job = run(dir, ["echo", "ok"], { HEAVY_LONG_SECONDS: "0" });
    await Promise.all([holder.done, job.done]);
    assert.equal(existsSync(marker), false);
    assert.match(job.stdout, /ok/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("newlines in the command cannot forge info fields", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-nl-"));
  try {
    const holder = run(dir, ["bash", "-c", "sleep 1.2", "\nsince_epoch=1\rpid=1"]);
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
    const r = spawnSync(heavy, ["echo", "ran"], { env: env(join(base, "link")), encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /refused/u);
    assert.doesNotMatch(r.stdout, /ran/u);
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
    assert.match(a.stderr, /0 ahead of you, 2 waiting/u);
    assert.match(b.stderr, /1 ahead of you, 2 waiting/u);
    assert.doesNotMatch(a.stderr, /over \d+ minutes/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// #2614: waits that can never end are refused before they take a slot.
function refused(args, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "heavy-refuse-"));
  try {
    return spawnSync(heavy, args, { env: env(dir, extra), encoding: "utf8", timeout: 10_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [name, args] of [
  ["tail --pid=1", ["tail", "--pid=1", "-f", "/dev/null"]],
  ["tail --pid 1", ["tail", "--pid", "1", "-f", "/dev/null"]],
  ["a pgrep lookup that falls back to PID 1", ["bash", "-c", "tail --pid=$(pgrep -o -x pytest || echo 1) -f /dev/null"]],
  ["a bare '|| echo 1)' fallback", ["bash", "-c", "x=$(thing || echo 1) ; sleep 1"]],
]) {
  test(`refuses ${name}`, () => {
    const done = refused(args);
    assert.equal(done.status, 2);
    assert.match(done.stderr, /heavy: refused/u);
    assert.match(done.stderr, /foreground|output file/u);
  });
}

test("refuses a --pid that is not a child of the caller", () => {
  const done = refused(["tail", `--pid=${process.ppid}`, "-f", "/dev/null"]);
  assert.equal(done.status, 2);
  assert.match(done.stderr, /not a child of the caller/u);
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
  const done = refused(["bash", "-c", "echo ok"], { HEAVY_ALLOW_PID_WAIT: "1" });
  assert.equal(done.status, 0);
});
