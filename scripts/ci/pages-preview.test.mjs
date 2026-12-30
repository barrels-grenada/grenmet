import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkFolder, unexpectedFolders } from "./pages-preview/check-artifact.mjs";
import {
  buildPlan,
  COMMENT_MARKER,
  commentBody,
  PREVIEW_APPS,
  pickPr,
  previewUrl,
  routeOf,
} from "./pages-preview/plan.mjs";

const NOT_PUBLISHED = /not published \(deploy: failure\)/u;
const FORK = /fork/u;
const SKIPPED_NOTE = /Not previewed: docs/u;
const workflow = (name) =>
  readFileSync(
    new URL(`../../.github/workflows/${name}`, import.meta.url),
    "utf8"
  );
const BUILD = workflow("pages-preview-build.yml");
const DEPLOY = workflow("pages-preview-deploy.yml");
const TOKEN_LINE = /secrets\.CLOUDFLARE_API_TOKEN/gu;

test("routeOf maps barrels pages and commit pages", () => {
  assert.equal(routeOf("barrels", "index.html"), "/");
  assert.equal(routeOf("barrels", "services/index.html"), "/services/");
  assert.equal(routeOf("barrels", "style.css"), null);
  assert.equal(routeOf("barrels", "partials/header.html"), null);
  assert.equal(routeOf("commit", "src/app/page.tsx"), "/");
  assert.equal(routeOf("commit", "content/posts/v1-0-0.mdx"), null);
});

test("buildPlan previews only listed static apps and names the rest", () => {
  const plan = buildPlan(
    [
      "apps/web/barrels/services/index.html",
      "apps/web/commit/content/posts/v1-0-0.mdx",
      "apps/web/docs/src/app/page.tsx",
      "apps/web/gms/src/app/page.tsx",
      "apps/api/fastapi/src/main.py",
    ],
    42
  );
  assert.deepEqual(
    plan.apps.map((a) => [a.app, a.project, a.branch, a.routes]),
    [
      ["barrels", "barrels", "pr-42", ["/", "/services/"]],
      ["commit", "commit", "pr-42", ["/"]],
    ]
  );
  assert.deepEqual(
    plan.notYet.map((n) => n.app),
    ["docs"]
  );
});

test("buildPlan is empty when no static app changed", () => {
  assert.deepEqual(buildPlan(["apps/web/gms/src/app/page.tsx"], 1), {
    apps: [],
    notYet: [],
  });
});

test("preview branches are never main", () => {
  assert.equal(
    previewUrl("barrels-acl", 7),
    "https://pr-7.barrels-acl.pages.dev"
  );
  for (const a of buildPlan(["apps/web/barrels/index.html"], 7).apps)
    assert.notEqual(a.branch, "main");
});

test("commentBody covers deploy success, failure, fork and empty", () => {
  const plan = buildPlan(
    ["apps/web/barrels/index.html", "apps/web/docs/src/app/page.tsx"],
    5
  );
  const ok = commentBody({
    plan,
    outcomes: { deploy: "success", smoke: "success" },
    runUrl: "https://example.test/run",
  });
  assert.ok(ok.startsWith(COMMENT_MARKER));
  assert.ok(ok.includes("https://pr-5.barrels-acl.pages.dev | passed"));
  assert.match(ok, SKIPPED_NOTE);
  assert.match(
    commentBody({ plan, outcomes: { deploy: "failure", smoke: "skipped" } }),
    NOT_PUBLISHED
  );
  assert.match(commentBody({ plan, outcomes: {}, fork: true }), FORK);
  assert.ok(
    commentBody({ plan: { apps: [], notYet: [] }, outcomes: {} }).includes(
      "No previewable static app"
    )
  );
});

test("every previewable app has a build command and an output folder", () => {
  for (const app of Object.values(PREVIEW_APPS)) {
    assert.ok(app.command.length > 0);
    assert.ok(app.dir.startsWith("apps/web/"));
  }
});

test("the build workflow holds no secret, environment or write permission", () => {
  assert.ok(!BUILD.includes("secrets."));
  assert.ok(!BUILD.includes("environment:"));
  assert.ok(!BUILD.includes("write"));
  assert.ok(!BUILD.includes("pull_request_target"));
});

test("the deploy workflow runs from workflow_run, in the environment, with the secret once", () => {
  assert.ok(DEPLOY.includes("workflow_run:"));
  assert.ok(DEPLOY.includes("types: [completed]"));
  assert.ok(DEPLOY.includes("environment: cloudflare-preview"));
  assert.equal((DEPLOY.match(TOKEN_LINE) ?? []).length, 1);
  assert.ok(DEPLOY.includes("head_repository.full_name == github.repository"));
  assert.ok(DEPLOY.includes("--ignore-scripts"));
  assert.ok(!DEPLOY.includes("npx"));
  assert.ok(DEPLOY.includes('--branch "pr-$PR_NUMBER"'));
  assert.ok(!DEPLOY.includes("pull_request:"));
});

test("each app is built, downloaded by name into its own folder, and addressed", () => {
  // A pattern that matches one artifact extracts it without its folder.
  assert.ok(!DEPLOY.includes("pattern:"));
  for (const [app, { subdomain }] of Object.entries(PREVIEW_APPS)) {
    const name = `pages-preview-${app}`;
    assert.ok(BUILD.includes(`name: ${name}\n`));
    assert.ok(
      DEPLOY.includes(
        `if: \${{ contains(fromJSON(needs.gate.outputs.names), '${app}') }}`
      )
    );
    assert.ok(
      DEPLOY.includes(
        `name: ${name}\n          path: incoming/${name}\n          run-id:`
      )
    );
    // Cloudflare's own address for the project, not the plain project name.
    const [{ url }] = buildPlan([`apps/web/${app}/index.html`], 7).apps;
    assert.equal(url, `https://pr-7.${subdomain}.pages.dev`);
  }
});

test("every action in both workflows is pinned by full SHA", () => {
  for (const line of `${BUILD}\n${DEPLOY}`
    .split("\n")
    .filter((l) => l.includes("uses:") && !l.includes("./")))
    assert.match(line, /@[0-9a-f]{40} # v/u, `unpinned: ${line}`);
});

function folder(setup) {
  const root = mkdtempSync(path.join(tmpdir(), "preview-check-"));
  try {
    setup(root);
    return checkFolder(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("checkFolder accepts plain static files", () => {
  assert.deepEqual(
    folder((r) => {
      writeFileSync(path.join(r, "index.html"), "x");
      writeFileSync(path.join(r, "_headers"), "x");
      mkdirSync(path.join(r, "a"));
      writeFileSync(path.join(r, "a", "index.html"), "x");
    }),
    []
  );
});

test("checkFolder refuses code, settings, symlinks and empty folders", () => {
  for (const name of [
    "_worker.js",
    "_routes.json",
    "wrangler.toml",
    "wrangler.json",
    "wrangler.jsonc",
  ])
    assert.equal(
      folder((r) => {
        writeFileSync(path.join(r, "index.html"), "x");
        writeFileSync(path.join(r, name), "x");
      }).length,
      1,
      name
    );
  assert.equal(
    folder((r) => {
      writeFileSync(path.join(r, "index.html"), "x");
      mkdirSync(path.join(r, "sub", "functions"), { recursive: true });
    }).length,
    1
  );
  assert.equal(
    folder((r) => {
      writeFileSync(path.join(r, "index.html"), "x");
      symlinkSync("/etc/passwd", path.join(r, "link"));
    }).length,
    1
  );
  assert.deepEqual(
    folder(() => undefined),
    ["no files"]
  );
});

test("unexpectedFolders flags artifacts the plan did not ask for", () => {
  assert.deepEqual(
    unexpectedFolders(["pages-preview-barrels", "pages-preview-evil"], [
      "barrels",
    ]),
    ["pages-preview-evil"]
  );
});

test("pickPr takes the one pull request at the built commit", () => {
  const a = { number: 1, head: { sha: "aaa" } };
  const b = { number: 2, head: { sha: "bbb" } };
  assert.equal(pickPr([a, b], "bbb"), "2");
  assert.equal(pickPr([a, { number: 3, head: { sha: "aaa" } }], "aaa"), "");
  assert.equal(pickPr([a], "zzz"), "");
  assert.equal(pickPr([], "aaa"), "");
  assert.equal(pickPr(undefined, "aaa"), "");
});
