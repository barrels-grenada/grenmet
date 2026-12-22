// The pnpm store and the Playwright browser are shared copies, saved only by a
// push to dev or main (docs/operations/release-runbook.md, "Shared dependency
// caches"), and the browser install is bounded and retried.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "scripts/ci/install-chromium.sh");

const ACTION_FILE = /^action\.ya?ml$/u;

/** Every workflow and composite action under `base`, in either extension. */
function sourcesIn(base) {
  const workflows = join(base, ".github/workflows");
  const actions = join(base, ".github/actions");
  return [
    ...readdirSync(workflows).map((name) => join(workflows, name)),
    ...readdirSync(actions).flatMap((name) =>
      readdirSync(join(actions, name))
        .filter((file) => ACTION_FILE.test(file))
        .map((file) => join(actions, name, file))
    ),
  ];
}

const STEP_START = /^\s*- /mu;
const BUILT_IN_PNPM_CACHE = /^\s*cache:\s*["']?pnpm/mu;
const SAVES = /\buses["']?:\s*["']?actions\/cache(?:\/save)?@/iu;
const SHARED = /ms-playwright|pnpm-store/u;
// A path built from a variable could be either shared directory.
const VARIABLE_PATH = /^\s*path:.*\$\{\{/mu;
// The whole condition, so nothing can negate or widen it.
const TRUSTED_SAVE =
  /^\s*if: steps\.[a-z-]+\.outputs\.cache-hit != 'true' && github\.event_name == 'push' && \(github\.ref == 'refs\/heads\/dev' \|\| github\.ref == 'refs\/heads\/main'\)$/u;
const NEXT_KEY = /^\s*[a-z-]+:(?:\s|$)/u;
const IGNORED_LINE = /^\s*(?:#.*)?$/u;
const BARE_INSTALL = /playwright install/u;
// Only for a checkout older than the script (staging-smoke.yml's journeys).
const FALLBACK =
  "run: if [ -f scripts/ci/install-chromium.sh ]; then bash scripts/ci/install-chromium.sh; else pnpm exec playwright install --with-deps chromium; fi";

function hasTrustedCondition(step) {
  const lines = step.split("\n").filter((line) => !IGNORED_LINE.test(line));
  const at = lines.findIndex((line) => TRUSTED_SAVE.test(line));
  // A following line that is not a key would continue the expression.
  return at >= 0 && (at + 1 === lines.length || NEXT_KEY.test(lines[at + 1]));
}

/** Steps that would write one of the shared caches from somewhere else. */
function badWriters(source) {
  if (BUILT_IN_PNPM_CACHE.test(source)) {
    return ["setup-node's cache: pnpm saves on every miss"];
  }
  return source
    .split(STEP_START)
    .filter(
      (step) =>
        SAVES.test(step) &&
        (SHARED.test(step) || VARIABLE_PATH.test(step)) &&
        !hasTrustedCondition(step)
    );
}

test("only a push to dev or main saves the shared pnpm store and browser", () => {
  for (const path of sourcesIn(root)) {
    assert.deepEqual(badWriters(readFileSync(path, "utf8")), [], path);
  }
});

const CONDITION =
  "steps.a.outputs.cache-hit != 'true' && github.event_name == 'push' && (github.ref == 'refs/heads/dev' || github.ref == 'refs/heads/main')";
const save = ({
  condition = CONDITION,
  after = [],
  uses = "actions/cache/save@abc",
  path = "~/.cache/ms-playwright",
  key = "browser",
} = {}) =>
  [
    `      - if: ${condition}`,
    ...after,
    `        uses: ${uses}`,
    "        with:",
    `          path: ${path}`,
    `          key: ${key}`,
  ].join("\n");

const expression = (name) => `\${{ env.${name} }}`;

test("the writer check accepts the trusted condition and nothing looser", () => {
  assert.deepEqual(badWriters(save()), []);
  const broken = {
    "no condition": save({ condition: "always()" }),
    negation: save({ condition: `\${{ !(${CONDITION}) }}` }),
    "|| on the next line": save({ after: ["          || always()"] }),
    "path and key from variables": save({
      condition: "always()",
      path: expression("DIR"),
      key: expression("KEY"),
    }),
    "quoted uses": save({
      condition: "always()",
      uses: '"actions/cache/save@abc"',
    }),
    "combined action": save({
      condition: "always()",
      uses: "actions/cache@abc",
    }),
    "setup-node cache": "        cache: pnpm",
  };
  for (const [name, source] of Object.entries(broken)) {
    assert.equal(badWriters(source).length, 1, name);
  }
});

test("an action.yaml is read like an action.yml", (t) => {
  const base = mkdtempSync(join(tmpdir(), "shared-caches-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, ".github/workflows"), { recursive: true });
  mkdirSync(join(base, ".github/actions/x"), { recursive: true });
  const action = join(base, ".github/actions/x/action.yaml");
  writeFileSync(action, save({ condition: "always()" }));
  assert.deepEqual(sourcesIn(base), [action]);
  assert.equal(badWriters(readFileSync(action, "utf8")).length, 1);
});

const INSTALLERS = [
  "e2e.yml",
  "ci-shared-caches.yml",
  "pages-preview-deploy.yml",
  "staging-smoke.yml",
];
const workflow = (name) =>
  readFileSync(join(root, ".github/workflows", name), "utf8");

test("workflows install Chromium only through the bounded script", () => {
  for (const name of INSTALLERS) {
    const source = workflow(name).replace(FALLBACK, "");
    assert.ok(
      source.includes("run: bash scripts/ci/install-chromium.sh"),
      name
    );
    assert.ok(!BARE_INSTALL.test(source), name);
  }
});

const DEFAULT_SECONDS = /CHROMIUM_ATTEMPT_SECONDS:-(\d+)\}/u;
const STEP_SECONDS = /CHROMIUM_ATTEMPT_SECONDS: "(\d+)"/u;
const STEP_MINUTES = /timeout-minutes: (\d+)/u;

test("the worst case ends before the calling step is cut off", () => {
  const fallback = Number(
    DEFAULT_SECONDS.exec(readFileSync(script, "utf8"))[1]
  );
  for (const name of INSTALLERS) {
    const steps = workflow(name)
      .split(STEP_START)
      .filter((step) => step.includes("bash scripts/ci/install-chromium.sh"));
    assert.ok(steps.length > 0, name);
    for (const step of steps) {
      const limit = Number(STEP_SECONDS.exec(step)?.[1] ?? fallback);
      // Two phases of two attempts, 10s to kill each, 70s of package repair.
      // Two ldd calls and one font check can take 3s each.
      const worst = 4 * (limit + 10) + 70 + 3 * 3;
      assert.ok(worst + 30 <= Number(STEP_MINUTES.exec(step)?.[1]) * 60, name);
    }
  }
});

/** Runs the script against a fake Playwright whose body is `body`. */
function install(t, body, seconds = "1", probe = null) {
  const dir = mkdtempSync(join(tmpdir(), "install-chromium-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const executable = (name, text) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\n${text}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  executable("sudo", 'exec "$@"');
  executable("dpkg", 'echo "repair" >> "$TEST_LOG"');
  if (probe) {
    for (const path of [
      "chromium-1/chrome-linux64/chrome",
      "chromium_headless_shell-1/chrome-headless-shell-linux64/chrome-headless-shell",
    ]) {
      const binary = join(dir, "browsers", path);
      mkdirSync(dirname(binary), { recursive: true });
      writeFileSync(binary, "", { mode: 0o755 });
    }
    executable(
      "ldd",
      `basename "$1" >> "$TEST_LOG"
echo "libc.so => /lib/libc.so"
${probe.ldd ?? ""}`
    );
    executable(
      "fc-list",
      probe.fonts ??
        '[ "$1" = "Liberation Sans:lang=en" ] && echo "Liberation Sans"'
    );
  }
  const log = join(dir, "log");
  writeFileSync(log, "");
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PLAYWRIGHT_BIN: executable(
        "playwright",
        `echo "$*" >> "$TEST_LOG"\n${body}`
      ),
      PLAYWRIGHT_BROWSERS_PATH: join(dir, "browsers"),
      CHROMIUM_ATTEMPT_SECONDS: seconds,
      TEST_LOG: log,
    },
  });
  return { result, calls: readFileSync(log, "utf8").trim().split("\n") };
}

const checked = ["install chromium", "chrome", "chrome-headless-shell"];

test("resolved libraries and a text font skip install-deps", (t) => {
  const { result, calls } = install(t, "exit 0", "1", {});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, checked);
  assert.ok(result.stdout.includes("skipping install-deps"));
});

test("missing dependencies and inconclusive checks use install-deps", (t) => {
  for (const [reason, probe] of [
    ["binary", undefined],
    [
      "not found",
      { ldd: 'case "$1" in *shell) echo "libx => not found" ;; esac' },
    ],
    ["ldd failed", { ldd: 'case "$1" in *shell) exit 1 ;; esac' }],
    ["font", { fonts: "exit 0" }],
    ["font", { fonts: "exit 1" }],
  ]) {
    const { result, calls } = install(t, "exit 0", "1", probe);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls, [
      ...(probe ? checked : ["install chromium"]),
      "install-deps chromium",
    ]);
    assert.ok(result.stdout.includes(reason), reason);
  }
});

test("a limit that is not a whole number is refused before any install", (t) => {
  for (const seconds of ["0", "1.5", "2m", "-1"]) {
    const { result, calls } = install(t, "exit 0", seconds);
    assert.equal(result.status, 1, seconds);
    assert.ok(result.stdout.includes("::error::CHROMIUM_ATTEMPT_SECONDS"));
    assert.deepEqual(calls, [""], seconds);
  }
});

test("an install that hangs is stopped, retried once, then reported", (t) => {
  const { result, calls } = install(t, "sleep 30");
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls, ["install chromium", "install chromium"]);
  assert.ok(result.stdout.includes("::error::Chromium download: gave up"));
});

test("an install that fails once and then works succeeds", (t) => {
  const { result, calls } = install(
    t,
    'if [ ! -f "$TEST_LOG.failed" ]; then touch "$TEST_LOG.failed"; exit 1; fi'
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(calls, [
    "install chromium",
    "install chromium",
    "install-deps chromium",
  ]);
});

test("system libraries have the same bound, with a dpkg repair before the retry", (t) => {
  const { result, calls } = install(
    t,
    'if [ "$1" = install-deps ]; then sleep 30; fi'
  );
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls, [
    "install chromium",
    "install-deps chromium",
    "repair",
    "install-deps chromium",
  ]);
});
