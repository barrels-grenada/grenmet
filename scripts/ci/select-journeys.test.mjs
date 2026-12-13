import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { workspaceGraph } from "./select-images.mjs";
import { JOURNEYS, plan, selectJourneys } from "./select-journeys.mjs";

const ALL = JOURNEYS.map((journey) => journey.id);

test("a bookings change runs the bookings journeys only", () => {
  assert.deepEqual(selectJourneys(["apps/web/bookings/src/a.ts"]), [
    "bookings",
  ]);
});

test("a salesbus change runs the salesbus spec only", () => {
  assert.deepEqual(selectJourneys(["apps/pwa/salesbus/src/a.ts"]), [
    "salesbus",
  ]);
});

test("a shared web package runs the apps that depend on it", () => {
  const apps = selectJourneys(["packages/ui/src/a.ts"]);
  assert.ok(apps.includes("bookings") && apps.includes("auth"));
});

test("the phone kit runs the phone apps that depend on it", () => {
  const apps = selectJourneys(["packages/pwa-kit/src/a.ts"]);
  assert.ok(apps.includes("printix") && apps.includes("salesbus"), apps.join());
});

test("a phone app runs when any workspace package it depends on changes", () => {
  const graph = workspaceGraph();
  for (const journey of JOURNEYS.filter((j) =>
    j.path.startsWith("apps/pwa/")
  )) {
    const deps = graph.dependencies.get(journey.path);
    assert.ok(deps && deps.size > 0, journey.path);
    for (const dep of deps)
      assert.ok(
        selectJourneys([`${dep}/src/changed.ts`]).includes(journey.id),
        `${journey.id} on ${dep}`
      );
  }
});

test("the API and the lockfile run everything", () => {
  assert.deepEqual(selectJourneys(["apps/api/fastapi/src/x.py"]), ALL);
  assert.deepEqual(selectJourneys(["pnpm-lock.yaml"]), ALL);
});

test("docs alone run nothing", () => {
  assert.deepEqual(selectJourneys(["docs/a.md", "README.md"]), []);
});

test("only a pull request is narrowed to @smoke and the touched apps", () => {
  const paths = ["apps/web/bookings/src/a.ts"];
  assert.deepEqual(plan(paths, "pull_request"), {
    apps: ["bookings"],
    smoke: true,
  });
  assert.deepEqual(plan(paths, "workflow_dispatch"), {
    apps: ALL,
    smoke: false,
  });
  assert.deepEqual(plan(paths, "push"), { apps: ALL, smoke: false });
});

test("an empty or failed file list never means run nothing on a pull request", () => {
  assert.deepEqual(plan([], "pull_request"), { apps: ALL, smoke: true });
});

test("every listed app has a Playwright suite and a step in e2e.yml", () => {
  const workflow = readFileSync(".github/workflows/e2e.yml", "utf8");
  for (const journey of JOURNEYS) {
    assert.ok(existsSync(`${journey.path}/e2e`), journey.path);
    assert.ok(existsSync(`${journey.path}/playwright.config.ts`), journey.path);
    assert.ok(workflow.includes(`',${journey.id},')`), journey.id);
  }
});

test("the select step runs under bash so a failed file list fails the step", () => {
  const workflow = readFileSync(".github/workflows/e2e.yml", "utf8");
  const step = workflow.slice(workflow.indexOf("id: journeys"));
  assert.ok(step.slice(0, step.indexOf("run: |")).includes("shell: bash"));
});

test("an app with no @smoke journey passes instead of failing the pull request", () => {
  const workflow = readFileSync(".github/workflows/e2e.yml", "utf8");
  const values = [...workflow.matchAll(/SMOKE_ARGS: (.*)/gu)].map(
    (match) => match[1]
  );
  assert.ok(values.length > 0);
  for (const value of values) {
    assert.ok(value.includes("--grep @smoke --pass-with-no-tests"), value);
  }
});
