// Runs Playwright for real with the staging reporters over two throwaway specs
// (no browser), so the exit code the release gate sees is what is checked
// (#1634): a parked journey warns, everything else still fails the run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkJourneySkips, checkParked } from "../ops/release-readiness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULES = join(HERE, "..", "..", "node_modules");
const STAGING = join(HERE, "..", "..", "tests", "staging");

const PARKED = "games-bingo.spec.ts";
const BLOCKING = "gms-desk.spec.ts";
const LIST = JSON.stringify([{ spec: PARKED, reason: "parked" }]);
const PASS = "expect(true).toBe(true);";
const FAIL = "expect(true).toBe(false);";
const FLAKY = "expect(info.retry).toBe(1);";

const spec = (title, body) =>
  `import { expect, test } from "@playwright/test";\n` +
  `test("${title}", async ({}, info) => { ${body} });\n`;

function play({
  parked = PASS,
  blocking = PASS,
  list = LIST,
  teardown,
  flags = {},
}) {
  const dir = mkdtempSync(join(tmpdir(), "parked-journeys-"));
  try {
    mkdirSync(join(dir, "specs"));
    symlinkSync(MODULES, join(dir, "node_modules"));
    writeFileSync(join(dir, "specs", PARKED), spec("a game", parked));
    writeFileSync(join(dir, "specs", BLOCKING), spec("the desk", blocking));
    writeFileSync(join(dir, "parked.json"), list);
    if (teardown)
      writeFileSync(
        join(dir, "teardown.mjs"),
        `export default () => { throw new Error("staging changed"); };\n`
      );
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const reporter = [
      join(STAGING, "safe-list-reporter.ts"),
      { parkedFile: join(dir, "parked.json"), summaryFile: summary },
    ];
    const config = {
      testDir: "./specs",
      projects: [{ name: "desktop" }],
      retries: 1,
      failOnFlakyTests: true,
      ...(teardown ? { globalTeardown: "./teardown.mjs" } : {}),
      reporter: [reporter, [join(STAGING, "skip-report.ts"), flags]],
    };
    writeFileSync(
      join(dir, "playwright.config.mjs"),
      `export default ${JSON.stringify(config)};\n`
    );
    const env = { ...process.env, CI: undefined };
    const run = spawnSync(
      join(MODULES, ".bin", "playwright"),
      ["test", "-c", "playwright.config.mjs"],
      { cwd: dir, env, encoding: "utf8", timeout: 120_000 }
    );
    return {
      code: run.status,
      log: `${run.stdout}${run.stderr}`,
      summary: readFileSync(summary, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const TITLE = `desktop > ${PARKED} > a game`;
const listed = () => [{ spec: PARKED, reviewBy: "2027-01-31" }];

test("a failed parked journey warns by name and the run passes", () => {
  const { code, log, summary } = play({ parked: FAIL });
  assert.equal(code, 0, log);
  assert.ok(log.includes(`warning, parked product: ${TITLE}`), log);
  assert.ok(
    log.includes("journey counts: passed 1, skipped 0, warned 1, total 2"),
    log
  );
  assert.ok(log.includes("run passed"), log);
  assert.ok(summary.includes(`warning, parked product: ${TITLE}`), summary);
  assert.equal(checkJourneySkips(log, [], "2026-12-22").ok, true);
  const parked = checkParked(log, listed, "2026-12-22");
  assert.equal(parked.ok, true);
  assert.equal(parked.warn, true);
  assert.ok(parked.detail.includes(`${TITLE} (warning, parked product)`));
  // Readiness reads the list itself: a warning for an unlisted journey fails.
  assert.equal(checkParked(log, () => [], "2026-12-22").ok, false);
});

test("a flaky parked journey warns too", () => {
  const { code, log } = play({ parked: FLAKY });
  assert.equal(code, 0, log);
  assert.ok(log.includes(`warning, parked product: ${TITLE}`), log);
});

test("a passing parked journey still runs and is named in the summary", () => {
  const { code, log, summary } = play({});
  assert.equal(code, 0, log);
  assert.ok(summary.includes(`passed, parked product: ${TITLE}`), summary);
  assert.ok(log.includes("journey counts: passed 2, skipped 0, total 2"), log);
});

test("a blocking journey still fails the run, whatever else happens", () => {
  const cases = {
    "blocking alone": { blocking: FAIL },
    "blocking beside parked": { blocking: FAIL, parked: FAIL },
    "blocking flaky": { blocking: FLAKY, parked: FAIL },
    "run-level error": { parked: FAIL, teardown: true },
    "empty list": { parked: FAIL, list: "[]" },
    "broken list": { parked: FAIL, list: "[" },
    "blocking journey on the list": {
      blocking: FAIL,
      list: JSON.stringify([{ spec: BLOCKING, reason: "parked" }]),
    },
    "unknown name on the list": {
      parked: FAIL,
      list: JSON.stringify([
        { spec: PARKED, reason: "parked" },
        { spec: "gone.spec.ts", reason: "parked" },
      ]),
    },
  };
  for (const [name, options] of Object.entries(cases)) {
    const { code, log } = play(options);
    assert.equal(code, 1, `${name}\n${log}`);
    assert.ok(log.includes("run failed"), `${name}\n${log}`);
  }
});

test("a missing required secret still fails a run that only parked journeys failed", () => {
  const skip = `test.skip(true, "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set");`;
  const options = { parked: FAIL, blocking: skip };
  // Without the requirement the run passes, so the requirement is what fails it.
  assert.equal(play(options).code, 0);
  const { code, log } = play({ ...options, flags: { requireAccount: true } });
  assert.equal(code, 1, log);
});
