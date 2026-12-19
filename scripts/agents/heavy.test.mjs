// Tests for scripts/agents/heavy (#2411): first come first served, dead tickets
// skipped, holders named. Every test uses its own temp HEAVY_LOCK_DIR.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    assert.match(first.stderr, /slot 1: pid \d+, running \d+m, sleep 2\.5/u);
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
