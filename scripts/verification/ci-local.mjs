#!/usr/bin/env node
// One ordered, local reproduction of GitHub CI with an HTML report, so the
// factory and the owner can test on marcus100 before pushing.
//
//   pnpm ci:local                       every stage, stop at the first failure
//   pnpm ci:local --list                print the stages and their commands
//   pnpm ci:local --only static,rules   just those stages
//   pnpm ci:local --from api            this stage and every later one
//   pnpm ci:local --keep-going          run every stage even after a failure
//   pnpm ci:local --with-fuzz           include the Schemathesis fuzz stage
//
// Each stage's output goes to reports/ci-local/<short-sha>/<stage>.log and the
// run ends with reports/ci-local/<short-sha>/index.html. Heavy stages run
// through ~/.local/bin/heavy when it exists (run `pnpm ci:local` directly, not
// under heavy: see nestedHeavyProblem). The commands are the repository's
// own scripts (changed.mjs, run.mjs, backend.sh, e2e-api.sh, check-coverage.mjs);
// this file only orders them, times them and writes the report.
// Documentation: scripts/verification/README.md, docs/testing.md.

import { spawn, spawnSync } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { freemem } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseWebApps } from "../ci/check-ports.mjs";
import { selectCoverage } from "../ci/select-images.mjs";
import { apiLintCheck } from "./changed.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const HEAVY = join(process.env.HOME ?? "", ".local/bin/heavy");
const MEM_AVAILABLE = /MemAvailable:\s+(\d+) kB/u;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const PORT_TIMEOUT_MS = 800;
const MS = 1000;
const SECONDS_PER_MINUTE = 60;
const MIN_DISK_GIB = { fail: 5, warn: 20 };
// heavy itself waits below 3000 MB available.
const MIN_RAM_MIB = { fail: 2000, warn: 4000 };

// Ports the browser stage binds: the API and the PWAs. The web apps' ports come
// from docs/ports.md (the single source), so a renumbered app cannot drift here.
const BROWSER_WEB_APPS = [
  "auth",
  "gaa-admin",
  "gms",
  "cap",
  "bookings",
  "account",
];
const BROWSER_FIXED_PORTS = [
  { port: 3061, what: "Janitor PWA dev server" },
  { port: 3064, what: "Events Scanner PWA" },
];
// The host dev stack (`pnpm start`). The browser stage starts its own disposable
// PostgreSQL, Redis and Mailpit on free ports and its API on a free port, so
// these being busy is expected and only reported; they are never bound or stopped.
const DEV_STACK_PORTS = [
  { port: 8000, what: "dev-stack FastAPI" },
  { port: 5432, what: "dev-stack PostgreSQL" },
  { port: 6379, what: "dev-stack Redis" },
  { port: 1025, what: "dev-stack mail catcher SMTP" },
  { port: 8025, what: "Mailpit API" },
];
// The home stack on marcus100 (docs/ports.md, "Infrastructure and vendored").
// ci:local never binds these; being busy is expected and only reported.
const HOME_STACK_PORTS = [
  { port: 8081, what: "SURFACE web (nginx)" },
  { port: 8082, what: "SURFACE" },
  { port: 8083, what: "SURFACE" },
  { port: 9000, what: "wis2box minio (S3)" },
  { port: 3100, what: "wis2box grafana" },
];

// The one table of what a local run does not reproduce. A local PASS is a
// rehearsal: GitHub CI stays the required gate. The final summary, --list and the
// HTML report all print this table, and ci-local.test.mjs pins its names, so a gate
// cannot be dropped from the claim (or added to a stage) without the table changing.
// Gates that ci:local does run are in STAGES; everything else CI does is here.
export const NOT_COVERED_HEADING = "Not covered locally (GitHub CI only)";
export const NOT_COVERED_LOCALLY = [
  // Checks that exist only on GitHub.
  ["CodeQL", "code scanning needs GitHub's analysis service"],
  [
    "dependency-review",
    "compares the pull request's dependency diff on GitHub",
  ],
  ["secret-scan", "Gitleaks runs on the pushed commits"],
  ["ai-review", "advisory review worker (docs/agents/review-worker.md)"],
  ["rulesets drift", "reads the repository rulesets through the GitHub API"],
  ["smokeshow", "coverage comment posted on the pull request"],
  ["staging-smoke", "runs against the deployed staging environment"],
  ["live-contract", "runs against deployed services"],
  ["deploys", "image builds, promotion and releases"],
  // CI gates that need CI's shards, images or scanners.
  [
    "API endpoint ledger",
    "ci-api.yml endpoint-ledger combines the eight shards' ledgers; one local run is not a shard set",
  ],
  [
    "alembic upgrade head smoke and CMS migration rollback test",
    "ci-api.yml fuzz shard runs them on its own app database; the browser stage migrates a separate throwaway one",
  ],
  [
    "Trivy filesystem scan",
    "ci-api.yml security job uses GitHub's scanner and code scanning upload",
  ],
  [
    "Docker image builds and image smoke",
    "ci-api.yml docker (smoke-image.sh), ci-web.yml container-smoke and weather-images build real images",
  ],
  [
    "core storage integration",
    "ci-web.yml storage-integration (pnpm verify:storage); not part of a ci:local run",
  ],
  [
    "openapi.json freshness",
    "ci-api.yml docs regenerates the schema and diffs it against the committed file",
  ],
  [
    "pull-request UI smoke",
    "e2e.yml reads the pull request's file list through the GitHub API",
  ],
  [
    "SURFACE build and tests",
    "ci-surface.yml builds the SURFACE image and runs Django's checks and tests in it",
  ],
];

// Every step runs in GitHub's time zone: some step-up tests fail with 403
// step_up_required in a host zone such as UTC-4 (see managed.mjs).
export const CI_RUN_ENVIRONMENT = { CI_LOCAL: "1", TZ: "UTC" };

const pnpm = (name, ...args) => ({ name, command: "pnpm", args });
const node = (name, ...args) => ({ name, command: "node", args });

// `{mergeBase}` in a step's args becomes `git merge-base <--base ref> HEAD` and
// `{base}` the --base ref, as CI's range checks use the pull request's merge base.
const MERGE_BASE = "{mergeBase}";
const BASE_REF = "{base}";

// ci-api.yml test-shard sets no REDIS_URL (the limiter counts in each process) and
// pins the mail settings; managed.mjs reads this flag to match (VERIFY_CI_ENV).
const CI_API_ENVIRONMENT = { VERIFY_CI_ENV: "1" };

// ci-web.yml tier-list: the base's module tier list against this tree's. The tree
// holds the rule's own script, so this is the same comparison, not the trusted-tip one.
const TIER_LIST_SCRIPT = [
  "set -euo pipefail",
  'git rev-parse --verify --quiet "$0^{commit}" >/dev/null || { echo "base ref $0 not found; run git fetch origin" >&2; exit 1; }',
  'tmp="$(mktemp)"',
  "trap 'rm -f \"$tmp\"' EXIT",
  'git cat-file -e "$0:apps/api/fastapi/module-tiers.json" 2>/dev/null || { echo "The base has no module tier list yet."; exit 0; }',
  'git show "$0:apps/api/fastapi/module-tiers.json" > "$tmp"',
  'node scripts/guardrails/risk-tier.mjs --compare-tiers "$tmp" apps/api/fastapi/module-tiers.json',
].join("; ");

function apiLintStep() {
  const { name, command, args, cwd } = apiLintCheck();
  return { name, command, args, cwd };
}

// The ordered stages. `native` names a built-in check run before the steps.
// `heavy: false` stages are quick reads that never need the slot.
export const STAGES = [
  {
    id: "preflight",
    title: "Preflight",
    summary: "docker daemon, free ports, disk and memory, frozen lockfiles",
    native: "preflight",
    steps: [
      {
        name: "pnpm lockfile is current",
        command: "pnpm",
        args: ["install", "--frozen-lockfile", "--offline"],
      },
      {
        name: "strict peer dependencies (ci-web: Peer Dependencies)",
        command: "pnpm",
        args: [
          "install",
          "--frozen-lockfile",
          "--offline",
          "--strict-peer-dependencies",
        ],
      },
      {
        name: "uv lockfile is current",
        command: "uv",
        args: ["lock", "--check"],
      },
    ],
  },
  {
    id: "static",
    title: "Static checks",
    summary:
      "Biome, TypeScript, ruff and mypy (ci-web.yml, ci-api.yml quality)",
    steps: [
      pnpm("biome check (ci-web: Biome Check)", "check:ci", "--concurrency=4"),
      // Two at a time: four parallel tsc runs exceeded the agents.slice memory cap
      // on marcus100 (exit 137).
      pnpm("type-check (ci-web: Type Check)", "type-check", "--concurrency=2"),
      apiLintStep(),
    ],
  },
  {
    id: "rules",
    title: "Repository rules",
    summary:
      "guardrails (tests and range checks), delivery, verification, monitoring and docs tests, design system, API client drift, build and breaking changes",
    steps: [
      pnpm("guardrail tests", "test:guardrails"),
      pnpm("delivery tests", "test:delivery"),
      node(
        "Docker workspace dependencies (ci-web: Repository Guardrails)",
        "scripts/guardrails/check-docker-workspaces.mjs"
      ),
      pnpm("verification tests", "test:verification"),
      {
        name: "monitoring script tests (ci-web: Repository Guardrails)",
        command: "python3",
        args: ["-m", "unittest", "discover"],
        cwd: "scripts/monitoring",
      },
      pnpm(
        "range guardrails against the base (ci-web: Check pull request range)",
        "guardrails",
        "--base",
        MERGE_BASE,
        "--head",
        "HEAD"
      ),
      node(
        "commit trailers (ci-web: Check commit trailers)",
        "scripts/guardrails/check-commit-trailers.mjs",
        "--base",
        MERGE_BASE,
        "--head",
        "HEAD"
      ),
      {
        name: "module tier list (ci-web: Module tier list)",
        command: "bash",
        args: ["-c", TIER_LIST_SCRIPT, BASE_REF],
      },
      pnpm("docs tests", "test:docs"),
      pnpm("docs links", "docs:check-links"),
      pnpm("portfolio coverage", "docs:check-portfolio"),
      pnpm(
        "design-system drift (ci-web: Repository Drift)",
        "design-system:check"
      ),
      pnpm("design-system contrast", "design-system:contrast"),
      pnpm("regenerate API client", "generate:api-client"),
      node(
        "API drift and breaking-change checker tests (ci-api-client)",
        "--test",
        "scripts/api/check-api-drift.test.mjs",
        "scripts/api/check-api-breaking.test.mjs"
      ),
      pnpm("API client drift (ci-api-client)", "check:drift"),
      pnpm(
        "API client type-check (ci-api-client)",
        "--filter",
        "@barrelsgd/api-client",
        "run",
        "type-check"
      ),
      pnpm(
        "API client build (ci-api-client)",
        "--filter",
        "@barrelsgd/api-client",
        "run",
        "build"
      ),
      pnpm("API breaking changes", "check:api-breaking"),
    ],
  },
  {
    id: "web",
    title: "Web unit tests",
    summary: "every workspace package's Vitest suite (ci-web.yml tests)",
    steps: [pnpm("pnpm test", "test")],
  },
  {
    id: "api",
    title: "API tests",
    summary:
      "full FastAPI suite with coverage on a disposable PostgreSQL, with CI's API environment (backend.sh), then the collector suites",
    steps: [
      {
        ...node(
          "backend.sh with coverage (disposable stack, CI's environment)",
          "scripts/verification/run.mjs",
          "backend"
        ),
        env: CI_API_ENVIRONMENT,
      },
      {
        name: "collector fixture suites (ci-api: Operational Collector Tests)",
        command: "bash",
        args: ["scripts/verification/collectors.sh"],
      },
    ],
  },
  {
    id: "fuzz",
    title: "API fuzz",
    summary:
      "Schemathesis fuzz suite (ci-api.yml fuzz shard); slow, so optional",
    optional: true,
    steps: [
      {
        ...node(
          "backend.sh -m fuzz (disposable stack, CI's environment)",
          "scripts/verification/run.mjs",
          "backend",
          "-m",
          "fuzz"
        ),
        env: CI_API_ENVIRONMENT,
      },
    ],
  },
  {
    id: "browser",
    title: "Browser journeys",
    summary:
      "e2e-api.sh prepare, app builds, each app's Playwright suite, tests/journeys (e2e.yml)",
    steps: [
      {
        name: "journeys (ci-local-browser.sh)",
        command: "bash",
        args: ["scripts/verification/ci-local-browser.sh"],
      },
    ],
  },
  {
    id: "coverage",
    title: "Coverage floors",
    summary:
      "web coverage for the floor apps, then check-coverage.mjs for web and API",
    steps: [
      // Filter by directory: an app key (gmsadmin) need not match its package.
      ...selectCoverage([], "full").map(({ app, path }) => ({
        name: `${app} coverage`,
        command: "pnpm",
        args: ["--filter", `./${path}`, "run", "test:coverage"],
      })),
      node(
        "web coverage floors",
        "scripts/guardrails/check-coverage.mjs",
        "--only",
        "web"
      ),
      node(
        "API coverage floor",
        "scripts/guardrails/check-coverage.mjs",
        "--only",
        "api"
      ),
    ],
  },
];

export const STAGE_IDS = STAGES.map((stage) => stage.id);

// `--flag=value` splits at the first `=`.
const FLAG_VALUE = /[=](.*)/su;
const splitIds = (value) =>
  value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

/** Parses argv into options; throws on anything unknown so a typo never runs a stage set. */
export function parseArgs(argv) {
  const options = {
    only: undefined,
    from: undefined,
    keepGoing: false,
    withFuzz: false,
    list: false,
    help: false,
    base: "origin/dev",
  };
  const requireValue = (flag, value) => {
    if (!value || value.startsWith("--"))
      throw new Error(
        `${flag} needs a value (stages: ${STAGE_IDS.join(", ")})`
      );
    return value;
  };
  const switches = {
    "--keep-going": () => {
      options.keepGoing = true;
    },
    "--with-fuzz": () => {
      options.withFuzz = true;
    },
    "--list": () => {
      options.list = true;
    },
    "--help": () => {
      options.help = true;
    },
    "-h": () => {
      options.help = true;
    },
  };
  for (let i = 0; i < argv.length; i++) {
    // `--flag=value` and `--flag value` are the same.
    const [flag, inline] = argv[i].split(FLAG_VALUE);
    const value = () => requireValue(flag, inline ?? argv[++i]);
    if (switches[flag] && inline === undefined) switches[flag]();
    else if (flag === "--only")
      options.only = [
        ...new Set([...(options.only ?? []), ...splitIds(value())]),
      ];
    else if (flag === "--from") options.from = value();
    else if (flag === "--base") options.base = value();
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  const named = [
    ...(options.only ?? []),
    ...(options.from ? [options.from] : []),
  ];
  const unknown = named.find((id) => !STAGE_IDS.includes(id));
  if (unknown)
    throw new Error(
      `Unknown stage "${unknown}" (stages: ${STAGE_IDS.join(", ")})`
    );
  if (options.only && options.from)
    throw new Error("Use --only or --from, not both");
  if (options.only?.length === 0)
    throw new Error("--only needs at least one stage");
  return options;
}

/**
 * The stages a run executes, in the fixed CI order whatever order --only listed
 * them. The optional fuzz stage runs only with --with-fuzz or when --only names it.
 */
export function planStages(options, stages = STAGES) {
  let selected = stages;
  if (options.only)
    selected = stages.filter((stage) => options.only.includes(stage.id));
  else if (options.from) {
    const index = stages.findIndex((stage) => stage.id === options.from);
    selected = stages.slice(index);
  }
  return selected.filter(
    (stage) =>
      !stage.optional ||
      options.withFuzz ||
      (options.only?.includes(stage.id) ?? false)
  );
}

/** "1m 05s" or "42s". */
export function formatDuration(ms) {
  const seconds = Math.round(ms / MS);
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = seconds % SECONDS_PER_MINUTE;
  return minutes > 0
    ? `${minutes}m ${String(rest).padStart(2, "0")}s`
    : `${seconds}s`;
}

/** The "Not covered locally" list printed by --list and at the end of every run. */
export function notCoveredLines() {
  return [
    NOT_COVERED_HEADING,
    "A local pass does not replace GitHub CI, which stays the required gate.",
    ...NOT_COVERED_LOCALLY.map(([name, why]) => `  - ${name}: ${why}`),
  ];
}

/** Text for --list: one block per stage, marking what a run with these options skips. */
export function describePlan(options, stages = STAGES) {
  const planned = new Set(planStages(options, stages).map((stage) => stage.id));
  const lines = [];
  stages.forEach((stage, index) => {
    const optionalOff = stage.optional && !options.withFuzz;
    let state = "skip";
    if (planned.has(stage.id)) state = "run";
    else if (optionalOff)
      state = "skip (optional: add --with-fuzz or --only fuzz)";
    lines.push(`${index}  ${stage.id}  [${state}]  ${stage.summary}`);
    for (const step of stage.steps)
      lines.push(
        `     - ${step.name}: ${[step.command, ...step.args].join(" ")}`
      );
  });
  lines.push("", ...notCoveredLines());
  return lines.join("\n");
}

// --- preflight checks ------------------------------------------------------

/** Verdict for one port: `want` is "free" (we bind it), "up" (we connect to it) or "info". */
export function judgePort({ port, what }, want, listening) {
  if (want === "free")
    return listening
      ? {
          status: "fail",
          name: `port ${port} free`,
          detail: `${what} needs it, but something is listening`,
        }
      : { status: "pass", name: `port ${port} free`, detail: what };
  if (want === "up")
    return listening
      ? { status: "pass", name: `port ${port} up`, detail: what }
      : {
          status: "fail",
          name: `port ${port} up`,
          detail: `${what} is not running`,
        };
  return {
    status: "pass",
    name: `port ${port}`,
    detail: `${what}: ${listening ? "in use by the home or dev stack (expected, never bound or stopped here)" : "not running"}`,
  };
}

const verdict = (value, { fail, warn }) => {
  if (value < fail) return "fail";
  return value < warn ? "warn" : "pass";
};

/** Disk and memory verdicts from free bytes and available MiB. */
export function judgeResources({ diskBytes, memMiB }) {
  const diskGiB = diskBytes / GIB;
  const disk = verdict(diskGiB, MIN_DISK_GIB);
  const ram = verdict(memMiB, MIN_RAM_MIB);
  return [
    {
      status: disk,
      name: "disk space",
      detail: `${diskGiB.toFixed(1)} GiB free`,
    },
    { status: ram, name: "memory", detail: `${memMiB} MiB available` },
  ];
}

/** The ports each selected stage needs, from docs/ports.md. */
export function portsFor(stageIds, portsMarkdown) {
  const want = [];
  if (stageIds.includes("browser")) {
    const apps = parseWebApps(portsMarkdown);
    for (const name of BROWSER_WEB_APPS) {
      const app = apps.get(name);
      if (app)
        want.push({
          port: app.port,
          what: `${name} (production build)`,
          want: "free",
        });
    }
    for (const entry of BROWSER_FIXED_PORTS)
      want.push({ ...entry, want: "free" });
  }
  for (const entry of DEV_STACK_PORTS) want.push({ ...entry, want: "info" });
  for (const entry of HOME_STACK_PORTS) want.push({ ...entry, want: "info" });
  return want;
}

function isListening(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(PORT_TIMEOUT_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function dockerIdentity(needed) {
  const result = spawnSync(
    "docker",
    ["info", "--format", "{{.Name}} | server {{.ServerVersion}} | id {{.ID}}"],
    { encoding: "utf8", timeout: 20_000 }
  );
  if (result.status !== 0)
    return {
      status: needed ? "fail" : "warn",
      name: "docker daemon",
      detail: needed
        ? "not reachable; the api, fuzz and browser stages need it"
        : "not reachable (no selected stage needs it)",
    };
  const context = spawnSync("docker", ["context", "show"], {
    encoding: "utf8",
  });
  return {
    status: "pass",
    name: "docker daemon",
    detail: `${result.stdout.trim()} | context ${context.stdout.trim() || "unknown"}`,
  };
}

function memoryMiB() {
  try {
    const match = MEM_AVAILABLE.exec(readFileSync("/proc/meminfo", "utf8"));
    if (match) return Math.floor(Number(match[1]) / 1024);
  } catch {
    // Not Linux: fall back to free memory.
  }
  return Math.floor(freemem() / MIB);
}

async function runPreflight(stageIds) {
  const checks = [];
  const needsDocker = ["api", "fuzz", "browser"].some((id) =>
    stageIds.includes(id)
  );
  checks.push(dockerIdentity(needsDocker));
  const portsMarkdown = readFileSync(join(root, "docs/ports.md"), "utf8");
  for (const entry of portsFor(stageIds, portsMarkdown))
    checks.push(judgePort(entry, entry.want, await isListening(entry.port)));
  const fs = statfsSync(root);
  checks.push(
    ...judgeResources({ diskBytes: fs.bavail * fs.bsize, memMiB: memoryMiB() })
  );
  return checks;
}

/**
 * Memory caps for a shared machine: the agents.slice cgroup is about 9 GB and
 * other agents share it, so an uncapped run of ten pytest workers or several
 * tsc processes is killed by the kernel (exit 137, "interrupted"). Values already
 * in the environment win.
 */
export function memoryLimits(env) {
  const limits = {};
  if (!env.NODE_OPTIONS?.includes("max-old-space-size"))
    limits.NODE_OPTIONS = [env.NODE_OPTIONS, "--max-old-space-size=3072"]
      .filter(Boolean)
      .join(" ");
  if (!env.TEST_WORKERS) limits.TEST_WORKERS = "3";
  // The full API suite at three workers outlasts heavy's one-hour default.
  if (!env.HEAVY_MAX_SECONDS) limits.HEAVY_MAX_SECONDS = "10800";
  return limits;
}

// Stages whose steps outlast heavy's default one-hour limit.
const LONG_STAGES = ["web", "api", "fuzz", "browser", "coverage"];

/**
 * ci:local wraps each step in `heavy` itself, so every step gets
 * HEAVY_MAX_SECONDS (3 hours here). When the whole run is already inside a heavy
 * (HEAVY_INSIDE), each step passes straight through and the outer heavy's limit
 * covers the run: one hour unless HEAVY_MAX_SECONDS was set when that heavy
 * started. The limit cannot be raised from inside, so a long plan is refused with
 * the exact invocation to use. CI_LOCAL_ALLOW_NESTED=1 overrides.
 * Returns the message, or undefined when the run may start.
 */
export function nestedHeavyProblem(env, stageIds, heavyInstalled) {
  if (!(heavyInstalled && env.HEAVY_INSIDE)) return;
  if (env.HEAVY_MAX_SECONDS || env.CI_LOCAL_ALLOW_NESTED) return;
  if (!stageIds.some((id) => LONG_STAGES.includes(id))) return;
  return [
    "ci:local is running inside heavy with its default one-hour limit, which would stop a long stage part-way.",
    "Run it directly (it wraps each step in heavy itself, 3 hours each):  pnpm ci:local",
    "or start heavy with the longer limit:  HEAVY_MAX_SECONDS=10800 ~/.local/bin/heavy pnpm ci:local",
    "(CI_LOCAL_ALLOW_NESTED=1 runs anyway under the one-hour limit.)",
  ].join("\n");
}

// --- running ---------------------------------------------------------------

function git(args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

// Heavy commands share the machine's one slot; a nested call passes straight through.
function wrap(step) {
  if (existsSync(HEAVY) && !process.env.HEAVY_INSIDE)
    return { command: HEAVY, args: [step.command, ...step.args] };
  return { command: step.command, args: step.args };
}

let active;
let interrupted = false;
function stop() {
  interrupted = true;
  if (!active?.pid) return;
  try {
    process.kill(-active.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/**
 * Replaces `{mergeBase}` and `{base}` in a step's args. `mergeBase` is the
 * merge-base lookup (injected for tests); it returns "" when the ref is unknown.
 */
export function resolveArgs(args, base, mergeBase) {
  let resolved;
  return args.map((arg) => {
    if (arg === BASE_REF) return base;
    if (arg !== MERGE_BASE) return arg;
    resolved ??= mergeBase(base);
    return resolved;
  });
}

function runStep(step, log, ctx) {
  return new Promise((resolve) => {
    const args = resolveArgs(step.args, ctx.base, (ref) =>
      git(["merge-base", ref, "HEAD"])
    );
    if (args.includes("")) {
      log.write(
        `\nNo merge base between ${ctx.base} and HEAD; run \`git fetch origin\` or pass --base <ref>.\n`
      );
      resolve(1);
      return;
    }
    const wrapped = wrap({ command: step.command, args });
    log.write(
      `\n$ ${[step.command, ...args].join(" ")}${step.cwd ? `  (in ${step.cwd})` : ""}\n`
    );
    const child = spawn(wrapped.command, wrapped.args, {
      cwd: join(root, step.cwd ?? ""),
      env: { ...ctx.env, ...step.env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    active = child;
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on("error", (error) => {
      log.write(`could not start ${wrapped.command}: ${error.message}\n`);
      resolve(127);
    });
    child.on("close", (code) => {
      active = undefined;
      resolve(code ?? 1);
    });
  });
}

const STATUS_RANK = { fail: 2, warn: 1, pass: 0 };

async function runStage(stage, ctx) {
  const logPath = join(ctx.dir, `${stage.id}.log`);
  const log = createWriteStream(logPath);
  const started = Date.now();
  const stepResults = [];
  let ok = true;
  if (stage.native === "preflight") {
    const checks = await runPreflight(ctx.stageIds);
    for (const check of checks) {
      log.write(
        `${check.status.toUpperCase().padEnd(4)} ${check.name}: ${check.detail}\n`
      );
      console.log(
        `    ${check.status.toUpperCase().padEnd(4)} ${check.name}: ${check.detail}`
      );
    }
    stepResults.push(
      ...checks.map((check) => ({
        name: check.name,
        status: check.status,
        detail: check.detail,
      }))
    );
    if (checks.some((check) => STATUS_RANK[check.status] === STATUS_RANK.fail))
      ok = false;
  }
  for (const step of stage.steps) {
    if (!ok && stage.native) break;
    if (interrupted) {
      ok = false;
      break;
    }
    const stepStart = Date.now();
    console.log(`    > ${step.name}`);
    const code = await runStep(step, log, ctx);
    stepResults.push({
      name: step.name,
      status: code === 0 ? "pass" : "fail",
      detail: `exit ${code}, ${formatDuration(Date.now() - stepStart)}`,
    });
    if (code !== 0) {
      ok = false;
      // A failed step ends its stage: later steps assume the earlier ones held.
      break;
    }
  }
  await new Promise((resolve) => log.end(resolve));
  return {
    id: stage.id,
    title: stage.title,
    status: ok ? "pass" : "fail",
    ms: Date.now() - started,
    log: `${stage.id}.log`,
    steps: stepResults,
  };
}

// --- report ----------------------------------------------------------------

const escapeHtml = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Playwright HTML reports and coverage HTML found on disk, as paths relative to `from`. */
export function findArtifacts(repoRoot, from) {
  const found = [];
  const add = (label, path) => {
    if (existsSync(join(repoRoot, path)))
      found.push({ label, href: relative(from, join(repoRoot, path)) });
  };
  const apps = join(repoRoot, "apps/web");
  if (existsSync(apps))
    for (const app of readdirSync(apps).sort()) {
      add(
        `Playwright report: ${app}`,
        `apps/web/${app}/playwright-report/index.html`
      );
      add(`Coverage: ${app}`, `apps/web/${app}/coverage/index.html`);
    }
  add(
    "Playwright report: printix",
    "apps/pwa/printix/playwright-report/index.html"
  );
  add("Playwright report: tests/journeys", "playwright-report/index.html");
  add("Coverage: API (pytest-cov HTML)", "apps/api/fastapi/htmlcov/index.html");
  return found;
}

/** The static report page: no scripts, no external assets. */
export function renderReport({ meta, results, notRun, artifacts }) {
  const failed = results.some((result) => result.status === "fail");
  let headline = "PASSED";
  if (failed) headline = "FAILED";
  else if (results.length === 0) headline = "NOTHING RAN";
  const rows = results
    .map(
      (result) => `<tr class="${escapeHtml(result.status)}">
<td>${escapeHtml(result.id)}</td><td>${escapeHtml(result.title)}</td>
<td>${escapeHtml(result.status.toUpperCase())}</td><td>${escapeHtml(formatDuration(result.ms))}</td>
<td>${result.log ? `<a href="${escapeHtml(result.log)}">log</a>` : ""}</td></tr>${(
        result.steps ?? []
      )
        .map(
          (step) =>
            `<tr class="step ${escapeHtml(step.status)}"><td></td><td colspan="2">${escapeHtml(step.name)}</td><td colspan="2">${escapeHtml(step.detail ?? "")}</td></tr>`
        )
        .join("")}`
    )
    .join("\n");
  const skipped = notRun.length
    ? `<h2>Stages not run this time</h2><ul>${notRun.map((entry) => `<li>${escapeHtml(entry.id)}: ${escapeHtml(entry.reason)}</li>`).join("")}</ul>`
    : "";
  const links = artifacts.length
    ? `<ul>${artifacts.map((a) => `<li><a href="${escapeHtml(a.href)}">${escapeHtml(a.label)}</a></li>`).join("")}</ul>`
    : "<p>No Playwright or coverage HTML report was found on disk.</p>";
  const github = NOT_COVERED_LOCALLY.map(
    ([name, why]) =>
      `<li><strong>${escapeHtml(name)}</strong>: ${escapeHtml(why)}</li>`
  ).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ci:local ${escapeHtml(meta.shortSha)}: ${headline}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ccc;padding:.3rem .5rem;text-align:left}
tr.pass td:nth-child(3){color:#0a6b2d;font-weight:600}tr.fail td:nth-child(3){color:#b00020;font-weight:600}
tr.step{font-size:.9em;color:#444}tr.step.fail{color:#b00020}tr.step.warn{color:#8a5a00}
code{background:#f2f2f2;padding:0 .25rem}
</style></head><body>
<h1>ci:local: ${headline}</h1>
<p>Commit <code>${escapeHtml(meta.sha)}</code> on <code>${escapeHtml(meta.branch)}</code>${meta.dirty ? " (uncommitted changes present)" : ""}.
Started ${escapeHtml(meta.started)}; total ${escapeHtml(formatDuration(meta.totalMs))}. Options: <code>${escapeHtml(meta.options)}</code>.</p>
<table><thead><tr><th>Stage</th><th>Name</th><th>Status</th><th>Duration</th><th>Log</th></tr></thead><tbody>
${rows}
</tbody></table>
${skipped}
<h2>Reports</h2>
${links}
<h2>${escapeHtml(NOT_COVERED_HEADING)}</h2>
<p>A local pass does not replace GitHub CI, which stays the required gate.</p>
<ul>${github}</ul>
</body></html>
`;
}

// --- main ------------------------------------------------------------------

function printHelp() {
  console.log(
    `Usage: pnpm ci:local [--only <stage,...> | --from <stage>] [--keep-going] [--with-fuzz] [--list]\nStages: ${STAGE_IDS.join(", ")}`
  );
}

/** Why each stage outside the plan is not in this run. */
function unselected(stages, options) {
  const planned = new Set(stages.map((stage) => stage.id));
  return STAGES.filter((stage) => !planned.has(stage.id)).map((stage) => ({
    id: stage.id,
    reason:
      stage.optional && !options.withFuzz
        ? "optional; add --with-fuzz"
        : "not selected",
  }));
}

/** Runs the stages in order; after a failure (without --keep-going) the rest are skipped. */
async function runAll(stages, options, ctx, notRun) {
  const results = [];
  let halted = false;
  for (const stage of stages) {
    if (halted) {
      notRun.push({
        id: stage.id,
        reason: "skipped after an earlier failure (use --keep-going)",
      });
      continue;
    }
    console.log(`\n== ${stage.id}: ${stage.title}`);
    const result = await runStage(stage, ctx);
    results.push(result);
    console.log(
      `== ${stage.id}: ${result.status.toUpperCase()} (${formatDuration(result.ms)})`
    );
    halted = interrupted || (result.status === "fail" && !options.keepGoing);
  }
  return results;
}

function writeSummary({ dir, shortSha, started, results, notRun }) {
  const meta = {
    sha: git(["rev-parse", "HEAD"]) || "unknown",
    shortSha,
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]) || "unknown",
    dirty: git(["status", "--porcelain"]) !== "",
    started: new Date(started).toISOString(),
    totalMs: Date.now() - started,
    options: process.argv.slice(2).join(" ") || "(none)",
  };
  const index = join(dir, "index.html");
  writeFileSync(
    index,
    renderReport({ meta, results, notRun, artifacts: findArtifacts(root, dir) })
  );
  console.log(`\nci:local report: ${index}`);
  for (const result of results)
    console.log(
      `${result.status === "pass" ? "PASS" : "FAIL"} ${result.id} (${formatDuration(result.ms)})`
    );
  for (const entry of notRun) console.log(`SKIP ${entry.id}: ${entry.reason}`);
  console.log(`\n${notCoveredLines().join("\n")}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return printHelp();
  if (options.list) {
    console.log(describePlan(options));
    return;
  }
  const stages = planStages(options);
  if (stages.length === 0) throw new Error("No stage selected");
  const nested = nestedHeavyProblem(
    process.env,
    stages.map((stage) => stage.id),
    existsSync(HEAVY)
  );
  if (nested) throw new Error(nested);
  const shortSha = git(["rev-parse", "--short", "HEAD"]) || "unknown";
  const dir = join(root, "reports/ci-local", shortSha);
  mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    ...CI_RUN_ENVIRONMENT,
    CI_LOCAL_LOG_DIR: dir,
    TURBO_SCM_BASE: options.base,
    ...memoryLimits(process.env),
  };
  const ctx = {
    dir,
    env,
    base: options.base,
    stageIds: stages.map((stage) => stage.id),
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const started = Date.now();
  const notRun = unselected(stages, options);
  const results = await runAll(stages, options, ctx, notRun);
  writeSummary({ dir, shortSha, started, results, notRun });
  if (results.some((result) => result.status === "fail") || interrupted)
    process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
