import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CODEQL_LANGUAGES,
  FULL_LABEL,
  GROUPS,
  MAX_PATHS,
  narrowJobs,
  normalizeRollout,
  recordSummary,
  runWebChecks,
  selectChecks,
  selectFromEvent,
  selectionRecord,
  writeShadowRecord,
} from "./select-checks.mjs";
import {
  narrowCoverage,
  selectCoverage,
  selectImages,
  selectJobs,
  webImages,
} from "./select-images.mjs";

const OUTPUT_LINE = /[=](.*)/su;
const API_SKIPPED = /- api\n/u;
const SHADOW_HEADING = /Check selection \(shadow\)/u;
const pr = (paths, extra = {}) =>
  selectChecks(paths, {
    mode: "affected",
    baseRef: "dev",
    rollout: "on",
    ...extra,
  });
const picked = (selection) => GROUPS.filter((group) => selection[group]);
const ALL = [...GROUPS];

// [name, changed paths, groups selected, CodeQL languages]
const table = [
  [
    "docs only",
    ["docs/operations/release-runbook.md", "README.md", "AGENTS.md"],
    [],
    [],
  ],
  ["agent skills", [".claude/skills/x/SKILL.md", ".vscode/README.md"], [], []],
  ["blog post", ["apps/web/commit/content/posts/v1-5-0.mdx"], ["webtests"], []],
  [
    "one web app",
    ["apps/web/bookings/src/lib/format.ts", "apps/web/bookings/src/x.css"],
    ["webtests", "journeys"],
    ["javascript-typescript"],
  ],
  [
    "web app that touches the CMS migration setup",
    ["apps/web/cms/src/lib/x.ts"],
    ["storage", "webtests", "journeys"],
    ["javascript-typescript"],
  ],
  [
    "phone app",
    ["apps/pwa/printix/src/app/page.tsx"],
    ["webtests", "journeys"],
    ["javascript-typescript"],
  ],
  [
    "shared package",
    ["packages/ui/src/components/ui/button.tsx"],
    ["storage", "webtests", "journeys"],
    ["javascript-typescript"],
  ],
  [
    "shared package the API tests read",
    ["packages/gms/src/sectors.ts"],
    ["api", "storage", "webtests", "journeys"],
    ["javascript-typescript"],
  ],
  [
    "web route folder the API tests read",
    ["apps/web/bookings/src/app/new-route/page.tsx"],
    ["api", "storage", "webtests", "journeys"],
    ["javascript-typescript"],
  ],
  [
    "API source",
    ["apps/api/fastapi/src/hr/service.py"],
    ["api", "storage", "webtests", "journeys", "apiContract"],
    ["python"],
  ],
  [
    "API tests only",
    ["apps/api/fastapi/tests/hr/test_service.py"],
    ["api", "storage", "apiContract"],
    ["python"],
  ],
  [
    "migration",
    ["apps/api/fastapi/src/hr/alembic/versions/0042_x.py"],
    ["api", "storage", "webtests", "journeys", "apiContract"],
    ["python"],
  ],
  [
    "committed contract",
    ["apps/api/fastapi/openapi.json"],
    ["api", "storage", "webtests", "journeys", "apiContract"],
    [],
  ],
  ["API docs", ["docs/api/contracts.md"], ["api", "storage"], []],
  ["port list the API tests read", ["docs/ports.md"], ["api", "storage"], []],
  [
    "generated client",
    ["packages/api-client/src/gen/types.ts"],
    ["api", "storage", "webtests", "journeys", "apiContract"],
    [],
  ],
  ["SURFACE only", ["surface/api/tempestas_api/settings.py"], [], []],
  [
    "mixed docs and one app",
    ["docs/a.md", "apps/web/gms/src/a.ts"],
    ["webtests", "journeys"],
    ["javascript-typescript"],
  ],
];

test("table: each change selects only the checks it can affect", () => {
  for (const [name, paths, groups, languages] of table) {
    const selection = pr(paths);
    assert.deepEqual(
      picked(selection),
      GROUPS.filter((g) => groups.includes(g)),
      name
    );
    assert.deepEqual(selection.codeql, languages, name);
    assert.equal(selection.full, false, name);
  }
});

test("table: everything-paths select every check", () => {
  for (const path of [
    ".github/workflows/ci-api.yml",
    ".github/labeler.yml",
    "scripts/ci/select-checks.mjs",
    "infra/github/rulesets.json",
    "infra/docker/docker-compose.deploy.yml",
    "package.json",
    "apps/web/auth/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "turbo.json",
    "biome.jsonc",
    "tsconfig.base.json",
    "apps/web/auth/tsconfig.json",
    "apps/api/fastapi/Dockerfile.prod",
    "apps/web/cms/Dockerfile",
    "uv.lock",
    "apps/api/fastapi/pyproject.toml",
  ]) {
    const selection = pr([path]);
    assert.deepEqual(picked(selection), ALL, path);
    assert.deepEqual(selection.codeql, CODEQL_LANGUAGES, path);
    assert.equal(selection.full, true, path);
  }
});

test("a path no rule names selects every check", () => {
  for (const path of [
    "scripts/production/smoke-image.sh",
    "scripts/verification/e2e-api.sh",
    "weird-new-top-folder/file.txt",
    "wis2box/x.json",
    "geonetcast/a.py",
    "private-note.txt",
  ])
    assert.equal(pr([path]).full, true, path);
  // One unknown path among known ones is enough.
  assert.equal(pr(["docs/a.md", "scripts/x.sh"]).full, true);
});

test("an empty, unavailable or oversized change list does not narrow", () => {
  assert.equal(pr([]).full, false);
  assert.deepEqual(picked(pr([])), []);
  assert.equal(pr(undefined).full, true);
  assert.equal(pr(null).full, true);
  const huge = Array.from({ length: MAX_PATHS + 1 }, (_, i) => `docs/${i}.md`);
  assert.equal(pr(huge).full, true);
});

test("only a pull request into dev is narrowed", () => {
  const docs = ["docs/a.md"];
  for (const options of [
    { mode: "affected", baseRef: "staging" },
    { mode: "affected", baseRef: "main" },
    { mode: "affected", baseRef: undefined },
    { mode: "full", baseRef: "dev" },
    { mode: "deployment", baseRef: "dev" },
  ]) {
    const selection = selectChecks(docs, options);
    assert.deepEqual(picked(selection), ALL, JSON.stringify(options));
    assert.deepEqual(selection.codeql, CODEQL_LANGUAGES);
  }
});

test("the ci:full label selects everything", () => {
  const selection = pr(["docs/a.md"], { labels: ["docs", FULL_LABEL] });
  assert.deepEqual(picked(selection), ALL);
  assert.deepEqual(picked(pr(["docs/a.md"], { labels: ["docs"] })), []);
});

test("every group has a path that selects it, so none is dead", () => {
  for (const group of GROUPS)
    assert.ok(
      table.some(([, paths]) => picked(pr(paths)).includes(group)),
      group
    );
});

test("narrowJobs replaces only the suite flags, only for dev pull requests", () => {
  const jobs = {
    python: true,
    collectors: true,
    webtests: true,
    storage: true,
  };
  const event = (base, labels = []) => ({
    pull_request: {
      base: { ref: base },
      labels: labels.map((name) => ({ name })),
    },
  });
  assert.deepEqual(
    narrowJobs(jobs, ["apps/web/gms/src/a.ts"], event("dev"), "affected", "on"),
    {
      python: false,
      collectors: true,
      webtests: true,
      storage: false,
    }
  );
  assert.equal(
    narrowJobs(
      jobs,
      ["apps/web/gms/src/a.ts"],
      event("staging"),
      "affected",
      "on"
    ),
    jobs
  );
  assert.equal(
    narrowJobs(
      jobs,
      ["apps/web/gms/src/a.ts"],
      { before: "a", after: "b" },
      "affected",
      "on"
    ),
    jobs
  );
  assert.equal(
    narrowJobs(jobs, ["apps/web/gms/src/a.ts"], event("dev"), "full", "on"),
    jobs
  );
  assert.equal(
    narrowJobs(
      jobs,
      ["docs/a.md"],
      event("dev", [FULL_LABEL]),
      "affected",
      "on"
    ).python,
    true
  );
});

test("selectFromEvent fails open when the diff cannot be listed", () => {
  const event = {
    pull_request: {
      base: { ref: "dev", sha: "b" },
      head: { sha: "h" },
      labels: [],
    },
  };
  const broken = () => {
    throw new Error("git unavailable");
  };
  const failed = selectFromEvent(event, "pull_request", broken);
  assert.deepEqual(picked(failed), ALL);
  const ok = selectFromEvent(
    event,
    "pull_request",
    (args) => (args[0] === "merge-base" ? "m\n" : "docs/a.md\0"),
    "on"
  );
  assert.deepEqual(picked(ok), []);
  // Scheduled, manual and push events never call git and run everything.
  const never = () => assert.fail("no diff needed");
  for (const name of ["schedule", "workflow_dispatch", "push"])
    assert.deepEqual(picked(selectFromEvent({}, name, never)), ALL, name);
});

test("the standalone entry point never fails and writes every output", () => {
  const dir = mkdtempSync(join(tmpdir(), "select-checks-"));
  try {
    const run = (eventBody) => {
      const output = join(dir, "output");
      const eventPath = join(dir, "event.json");
      writeFileSync(output, "");
      writeFileSync(eventPath, eventBody);
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("./select-checks.mjs", import.meta.url))],
        {
          cwd: dir,
          env: {
            ...process.env,
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_OUTPUT: output,
            GITHUB_EVENT_NAME: "pull_request",
          },
        }
      );
      assert.equal(result.status, 0, String(result.stderr));
      return Object.fromEntries(
        readFileSync(output, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split(OUTPUT_LINE).slice(0, 2))
      );
    };
    // No git repository here: the diff fails, so everything runs.
    const failed = run(
      JSON.stringify({
        pull_request: {
          base: { ref: "dev", sha: "b" },
          head: { sha: "h" },
          labels: [],
        },
      })
    );
    for (const group of GROUPS) assert.equal(failed[group], "true", group);
    assert.equal(failed.codeql, JSON.stringify(CODEQL_LANGUAGES));
    // An unreadable event also selects everything.
    const garbage = run("not json");
    for (const group of GROUPS) assert.equal(garbage[group], "true", group);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rollout: off and shadow run every check, on narrows", () => {
  const code = ["apps/web/gms/src/a.ts"];
  const run = (rollout) =>
    selectChecks(code, { mode: "affected", baseRef: "dev", rollout });
  for (const rollout of ["off", "shadow", undefined, "", "bogus", "SHADOW"]) {
    const selection = run(rollout);
    assert.deepEqual(picked(selection), ALL, String(rollout));
    assert.deepEqual(selection.codeql, CODEQL_LANGUAGES);
  }
  assert.equal(run(undefined).rollout, "shadow");
  assert.equal(run("bogus").rollout, "shadow");
  assert.equal(run("off").rollout, "off");
  assert.equal(run("off").would, undefined);
  assert.deepEqual(picked(run("on")), ["webtests", "journeys"]);
  assert.equal(run("On").rollout, "on");
  // Shadow remembers the decision `on` would take.
  assert.deepEqual(picked(run("shadow").would), ["webtests", "journeys"]);
  assert.deepEqual(
    selectChecks(["apps/web/gms/src/a.ts"], { baseRef: "dev" }).would.codeql,
    ["javascript-typescript"]
  );
});

test("rollout: events other than a dev pull request never record or narrow", () => {
  for (const rollout of ["off", "shadow", "on"]) {
    const selection = selectChecks(["docs/a.md"], {
      mode: "affected",
      baseRef: "staging",
      rollout,
    });
    assert.deepEqual(picked(selection), ALL, rollout);
    assert.equal(selection.would, undefined, rollout);
  }
});

test("rollout: narrowJobs changes nothing unless the rollout is on", () => {
  const jobs = {
    python: true,
    collectors: false,
    webtests: true,
    storage: true,
  };
  const event = { pull_request: { base: { ref: "dev" }, labels: [] } };
  const paths = ["apps/web/gms/src/a.ts"];
  for (const rollout of [undefined, "shadow", "off"])
    assert.equal(
      narrowJobs(jobs, paths, event, "affected", rollout),
      jobs,
      String(rollout)
    );
  assert.equal(narrowJobs(jobs, paths, event, "affected", "on").python, false);
});

test("shadow record lists what would be skipped", () => {
  const event = {
    pull_request: {
      number: 7,
      head: { sha: "abc" },
      base: { ref: "dev" },
      labels: [],
    },
  };
  const selection = selectChecks(["apps/web/gms/src/a.ts"], { baseRef: "dev" });
  const record = selectionRecord(selection, event);
  assert.equal(record.pr, 7);
  assert.equal(record.headSha, "abc");
  assert.deepEqual(record.wouldSkip, [
    "api",
    "storage",
    "apiContract",
    "codeql:python",
  ]);
  assert.match(recordSummary(record), API_SKIPPED);
  // No record outside shadow mode or without a pull request.
  assert.equal(
    selectionRecord(
      selectChecks(["x"], { baseRef: "dev", rollout: "on" }),
      event
    ),
    null
  );
  assert.equal(selectionRecord(selection, {}), null);
});

test("writeShadowRecord writes the JSON file and the job summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-record-"));
  try {
    const event = {
      pull_request: {
        number: 9,
        head: { sha: "def" },
        base: { ref: "dev" },
        labels: [],
      },
    };
    const file = join(dir, "ci-selection.json");
    const summary = join(dir, "summary.md");
    const selection = selectChecks(["apps/web/gms/src/a.ts"], {
      baseRef: "dev",
    });
    writeShadowRecord(selection, event, { file, summary });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).pr, 9);
    assert.match(readFileSync(summary, "utf8"), SHADOW_HEADING);
    assert.equal(
      writeShadowRecord(selection, {}, { file: join(dir, "no"), summary }),
      null
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a docs-only change selects nothing heavy, in shadow as well as on (#2623)", () => {
  const docs = [
    "docs/agents/workflow.md",
    "README.md",
    ".claude/skills/x/SKILL.md",
  ];
  for (const rollout of ["on", "shadow", undefined]) {
    const selection = selectChecks(docs, {
      mode: "affected",
      baseRef: "dev",
      rollout,
    });
    assert.deepEqual(picked(selection), [], String(rollout));
    assert.deepEqual(selection.codeql, [], String(rollout));
    assert.equal(selection.full, false, String(rollout));
  }
  // off still runs everything; so does every event other than a dev pull request.
  assert.deepEqual(
    picked(selectChecks(docs, { baseRef: "dev", rollout: "off" })),
    ALL
  );
  assert.deepEqual(picked(selectChecks(docs, { baseRef: "staging" })), ALL);
  assert.deepEqual(
    picked(selectChecks(docs, { mode: "full", baseRef: "dev" })),
    ALL
  );
  // An empty diff and a tested doc are not treated as docs-only.
  assert.deepEqual(picked(selectChecks([], { baseRef: "dev" })), ALL);
  assert.deepEqual(
    picked(selectChecks(["docs/ports.md"], { baseRef: "dev" })),
    ALL
  );
  // The suites and images agree: select-images skips them all for the same diff.
  assert.deepEqual(selectJobs(docs), {
    python: false,
    collectors: false,
    webtests: false,
    storage: false,
  });
  assert.deepEqual(selectImages(docs), { web: [], weather: [], api: false });
});

test("a change in packages/ui selects every web app (#2623)", () => {
  const paths = ["packages/ui/src/components/ui/button.tsx"];
  assert.deepEqual(
    selectImages(paths).web.map((image) => image.app),
    webImages.map((image) => image.app)
  );
  assert.deepEqual(picked(pr(paths)), ["storage", "webtests", "journeys"]);
  assert.equal(selectJobs(paths).webtests, true);
});

test("agent and editor config, CODEOWNERS, .gitignore and app .mdx select everything (#2623 review)", () => {
  for (const path of [
    ".claude/hooks/block-dangerous-git.mjs",
    ".claude/settings.json",
    ".codex/config.toml",
    ".agents/skills/x/run.sh",
    ".agents/skills/x/tool.py",
    ".devcontainer/devcontainer.json",
    ".vscode/tasks.json",
    ".claude/skills/x/page.mdx",
    "CODEOWNERS",
    ".gitignore",
    "apps/web/docs/src/content/guide.mdx",
    "apps/web/docs/src/content/notes.md",
    "apps/web/gms/page.mdx",
  ]) {
    const selection = pr([path]);
    assert.equal(selection.full, true, path);
    assert.deepEqual(picked(selection), ALL, path);
    // The shadow default does not treat them as docs-only either.
    assert.deepEqual(
      picked(selectChecks([path], { baseRef: "dev" })),
      ALL,
      path
    );
  }
  // Markdown there, docs/**/*.mdx and LICENSE stay docs-only.
  for (const path of [
    ".claude/skills/x/SKILL.md",
    ".vscode/README.md",
    "docs/a.mdx",
    "LICENSE",
  ])
    assert.deepEqual(picked(pr([path])), [], path);
});

test("only Markdown under docs/ is docs-only; data files there select everything (#2623 review)", () => {
  for (const path of [
    "docs/agents/routing.json",
    "docs/agents/benchmarks/tasks.json",
    ".claude/X.MD",
    ".claude/x.md.mjs",
  ]) {
    assert.deepEqual(picked(pr([path])), ALL, path);
    assert.deepEqual(
      picked(selectChecks([path], { baseRef: "dev" })),
      ALL,
      path
    );
  }
  for (const path of ["docs/a.md", "docs/b.mdx"])
    assert.deepEqual(picked(pr([path])), [], path);
});

test("Markdown outside docs/, the agent folders and the root runs everything (#2623 review)", () => {
  for (const path of [
    "apps/web/elections/public/images/CREDITS.md",
    "packages/ui/README.md",
    "scripts/x.md",
    "apps/web/gms/AGENTS.md",
    "infra/notes.md",
  ]) {
    assert.deepEqual(picked(pr([path])), ALL, path);
    assert.deepEqual(
      picked(selectChecks([path], { baseRef: "dev" })),
      ALL,
      path
    );
  }
  for (const path of ["docs/a.md", "README.md", "AGENTS.md", "LICENSE"])
    assert.deepEqual(picked(pr([path])), [], path);
});

// #3140: Type Check and Peer Dependencies skip for a docs-only pull request.
const webChecks = (paths, extra = {}) =>
  runWebChecks(paths, { mode: "affected", baseRef: "dev", ...extra });

test("runWebChecks: docs-only diff skips the web type check and peer audit", () => {
  for (const rollout of ["on", "shadow", undefined])
    assert.equal(
      webChecks(["docs/adr/0082-passkeys.md", "docs/adr/README.md"], {
        rollout,
      }),
      false,
      String(rollout)
    );
});

test("runWebChecks: agent-rules Markdown skips them (guardrails still run elsewhere)", () => {
  assert.equal(
    webChecks([
      "AGENTS.md",
      "docs/agents/workflow.md",
      ".claude/skills/x/SKILL.md",
      ".agents/skills/y/SKILL.md",
    ]),
    false
  );
});

test("runWebChecks: a mixed docs and code diff runs them", () => {
  assert.equal(
    webChecks(["docs/adr/README.md", "apps/web/bookings/src/lib/format.ts"]),
    true
  );
});

test("runWebChecks: a nested apps/web/*/AGENTS.md runs them", () => {
  assert.equal(webChecks(["apps/web/gms/AGENTS.md"]), true);
  assert.equal(
    webChecks(["docs/adr/README.md", "apps/web/gms/AGENTS.md"]),
    true
  );
});

test("runWebChecks: hooks, CI files and the full label keep them", () => {
  assert.equal(webChecks([".claude/hooks/x.mjs"]), true);
  assert.equal(webChecks([".github/workflows/ci-web.yml"]), true);
  assert.equal(
    webChecks(["docs/adr/README.md"], { labels: [FULL_LABEL] }),
    true
  );
});

test("runWebChecks: rollout off, pushes, promotion and unknown diffs keep them", () => {
  const docs = ["docs/adr/README.md"];
  assert.equal(webChecks(docs, { rollout: "off" }), true);
  assert.equal(runWebChecks(docs, { mode: "affected" }), true);
  assert.equal(webChecks(docs, { mode: "full" }), true);
  assert.equal(runWebChecks(docs, { mode: "affected", baseRef: "main" }), true);
  assert.equal(webChecks(undefined), true);
  assert.equal(webChecks([]), true);
});

test("enforce is the same switch as on (#3267)", () => {
  assert.equal(normalizeRollout("enforce"), "on");
  assert.equal(normalizeRollout(" ENFORCE "), "on");
  assert.equal(normalizeRollout("on"), "on");
  assert.equal(normalizeRollout(undefined), "shadow");
  assert.equal(normalizeRollout("garbage"), "shadow");
});

const prEvent = { pull_request: { base: { ref: "dev" }, labels: [] } };
const jobsFor = (paths, rollout) =>
  narrowJobs(
    selectJobs(paths, "affected"),
    paths,
    prEvent,
    "affected",
    rollout
  );

test("enforce: a web-only diff skips the API suites and keeps web ones", () => {
  const jobs = jobsFor(["apps/web/gms/src/lib/units.ts"], "enforce");
  assert.equal(jobs.python, false);
  assert.equal(jobs.webtests, true);
});

test("enforce: an API-only diff skips the web suites", () => {
  const jobs = jobsFor(["apps/api/fastapi/tests/test_health.py"], "enforce");
  assert.equal(jobs.python, true);
  assert.equal(jobs.webtests, false);
});

test("enforce: shared or ambiguous paths keep both suites", () => {
  for (const path of [
    "packages/api-client/src/index.ts",
    "apps/api/fastapi/openapi.json",
    "pnpm-lock.yaml",
    "package.json",
    "scripts/ci/select-checks.mjs",
    "something/unknown.txt",
  ]) {
    const jobs = jobsFor([path], "enforce");
    assert.equal(jobs.python, true, `${path} python`);
    assert.equal(jobs.webtests, true, `${path} webtests`);
  }
});

test("shadow and off keep every suite on a web-only diff", () => {
  for (const rollout of ["shadow", "off", undefined]) {
    const jobs = jobsFor(["apps/web/gms/src/lib/units.ts"], rollout);
    assert.equal(jobs.python, true);
    assert.equal(jobs.webtests, true);
  }
});

test("dev pushes keep every suite whatever the switch says", () => {
  const paths = ["apps/web/gms/src/lib/units.ts"];
  const jobs = narrowJobs(
    selectJobs(paths, "affected"),
    paths,
    { ref: "refs/heads/dev" },
    "affected",
    "enforce"
  );
  assert.equal(jobs.python, true);
  assert.equal(jobs.webtests, true);
});

test("coverage matrix follows the web suite selection (#3267)", () => {
  const gms = ["apps/web/gms/src/lib/units.ts"];
  assert.deepEqual(
    selectCoverage(gms).map((image) => image.app),
    ["gms"]
  );
  const api = ["apps/api/fastapi/tests/test_health.py"];
  const apiJobs = jobsFor(api, "enforce");
  assert.deepEqual(narrowCoverage(selectCoverage(api), apiJobs), []);
  const webJobs = jobsFor(gms, "enforce");
  assert.equal(narrowCoverage(selectCoverage(gms), webJobs).length, 1);
});

const coverageAppsFor = (
  paths,
  { rollout = "enforce", pullRequest = true } = {}
) => {
  const jobs = pullRequest
    ? jobsFor(paths, rollout)
    : selectJobs(paths, "affected");
  return narrowCoverage(selectCoverage(paths), jobs, paths, pullRequest)
    .map((image) => image.app)
    .sort();
};
const EVERY_COVERAGE_APP = selectCoverage([], "full")
  .map((image) => image.app)
  .sort();

test("coverage: API contract and sources the web tests read run every app (#3267)", () => {
  for (const path of [
    "apps/api/fastapi/openapi.json",
    "apps/api/fastapi/src/cap/ibf.py",
    "packages/api-client/src/index.ts",
  ]) {
    assert.deepEqual(coverageAppsFor([path]), EVERY_COVERAGE_APP, path);
  }
  // ports.md alone selects no web suite; with a web file it widens coverage.
  assert.deepEqual(
    coverageAppsFor(["docs/ports.md", "apps/web/gms/src/lib/units.ts"]),
    EVERY_COVERAGE_APP
  );
});

test("coverage: a path no web image owns runs every app", () => {
  assert.deepEqual(
    coverageAppsFor(["apps/web/barrels/src/page.tsx"]),
    EVERY_COVERAGE_APP
  );
});

test("coverage: a single-app web diff stays narrow, an API-test diff is empty", () => {
  assert.deepEqual(coverageAppsFor(["apps/web/gms/src/lib/units.ts"]), ["gms"]);
  assert.deepEqual(
    coverageAppsFor(["apps/api/fastapi/tests/test_health.py"]),
    []
  );
});

test("coverage: a dev push runs every coverage app", () => {
  assert.deepEqual(
    coverageAppsFor(["apps/web/gms/src/lib/units.ts"], { pullRequest: false }),
    EVERY_COVERAGE_APP
  );
});

test("sites on Cloudflare Pages build no image but keep their tests and coverage floor", () => {
  for (const app of ["docs", "signal", "mbia"])
    assert.deepEqual(selectImages([`apps/web/${app}/src/app/page.tsx`]), {
      web: [],
      weather: [],
      api: false,
    });
  assert.deepEqual(coverageAppsFor(["apps/web/signal/src/app/page.tsx"]), [
    "signal",
  ]);
  assert.deepEqual(coverageAppsFor(["apps/web/docs/src/app/page.tsx"]), []);
  // A shared package they use, a lockfile and a workspace manifest still reach them.
  for (const path of [
    "packages/ui/src/button.tsx",
    "pnpm-lock.yaml",
    "apps/web/cms/package.json",
  ]) {
    const apps = coverageAppsFor([path]);
    assert.ok(apps.includes("signal") && apps.includes("mbia"), path);
  }
  // Only Bookings uses this package.
  assert.deepEqual(coverageAppsFor(["packages/bookings-web/src/x.ts"]), [
    "bookings",
  ]);
  assert.ok(EVERY_COVERAGE_APP.includes("signal"));
  assert.ok(EVERY_COVERAGE_APP.includes("mbia"));
});
