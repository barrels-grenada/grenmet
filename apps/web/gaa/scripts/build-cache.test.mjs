import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseEnv } from "../src/env.ts";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const NAME = "@barrelsgd/web-gaa";

/** What turbo would do for a build of this app; it builds nothing. */
function plannedBuild(settings = {}) {
  const run = spawnSync(
    "node_modules/.bin/turbo",
    ["run", "build", `--filter=${NAME}`, "--dry=json"],
    { cwd: repository, encoding: "utf8", env: { ...process.env, ...settings } }
  );
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).tasks.find(
    ({ taskId }) => taskId === `${NAME}#build`
  );
}

test("a change of one setting is a new build, no change is the same one", () => {
  const before = plannedBuild();
  assert.equal(plannedBuild().hash, before.hash);
  for (const name of Object.keys(parseEnv({}))) {
    assert.notEqual(
      plannedBuild({ [name]: "https://changed.example.test" }).hash,
      before.hash,
      name
    );
  }
  const launch = { CF_PAGES_BRANCH: "main", GAA_LAUNCHED: "true" };
  assert.notEqual(
    plannedBuild({ ...launch, CF_PAGES_BRANCH: "staging" }).hash,
    plannedBuild(launch).hash
  );
});

test("the settings files and the finished site belong to the build", () => {
  const { resolvedTaskDefinition: build } = plannedBuild();
  assert.ok(build.inputs.includes(".env*"));
  assert.ok(build.outputs.includes("out/**"));
});
