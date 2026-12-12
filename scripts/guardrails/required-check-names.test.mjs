// Every check that infra/github/rulesets.json requires (dev, staging, main) must
// come from exactly one job across .github/workflows. A second job with the same
// name could report green under a required name and shadow the real one (#3537).
// Part of #3522. No YAML library at the repo root, so jobs are read by indent:
// a job is a two-space key under `jobs:`; its check name is its four-space
// `name:` or, without one, the key.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const ROOT = new URL("../../", import.meta.url);
const JOBS_LINE = /^jobs:\s*$/mu;
const TOP_LEVEL_KEY = /^\S/u;
const JOB_KEY = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/u;
const JOB_NAME = /^ {4}name:\s*(.+?)\s*$/u;
const TRAILING_COMMENT = /\s+#.*$/u;
const QUOTED = /^(["'])(.*)\1$/u;

/** Check names defined by each workflow's jobs: [{ file, job, name }]. */
export function jobChecks(file, text) {
  const start = JOBS_LINE.exec(text);
  if (!start) {
    return [];
  }
  const jobs = [];
  for (const line of text.slice(start.index).split("\n").slice(1)) {
    if (TOP_LEVEL_KEY.test(line)) {
      break;
    }
    const key = JOB_KEY.exec(line);
    if (key) {
      jobs.push({ file, job: key[1], name: key[1] });
      continue;
    }
    const name = JOB_NAME.exec(line);
    if (name && jobs.length > 0) {
      const raw = name[1];
      jobs.at(-1).name = QUOTED.test(raw)
        ? raw.replace(QUOTED, "$2")
        : raw.replace(TRAILING_COMMENT, "");
    }
  }
  return jobs;
}

function allJobChecks() {
  const dir = new URL(".github/workflows/", ROOT);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort()
    .flatMap((name) =>
      jobChecks(name, readFileSync(new URL(name, dir), "utf8"))
    );
}

function requiredContexts() {
  const rulesets = JSON.parse(
    readFileSync(new URL("infra/github/rulesets.json", ROOT), "utf8")
  );
  const found = [];
  for (const ruleset of rulesets) {
    for (const rule of ruleset.rules) {
      for (const check of rule.parameters?.required_status_checks ?? []) {
        found.push({ ruleset: ruleset.name, context: check.context });
      }
    }
  }
  return found;
}

test("the parser reads names, keys, quotes and stops at the next top-level key", () => {
  const text = [
    "name: x",
    "jobs:",
    "  a:",
    "    name: Alpha # note",
    "    runs-on: x",
    "  b:",
    '    name: "Beta # one"',
    "  c:",
    "    runs-on: x",
    "env:",
    "  d:",
    "    name: Not a job",
  ].join("\n");
  assert.deepEqual(
    jobChecks("f.yml", text).map((j) => j.name),
    ["Alpha", "Beta # one", "c"]
  );
});

test("the rulesets require checks, and every one is read", () => {
  const contexts = requiredContexts();
  assert.ok(contexts.length >= 10, "expected the dev, staging and main checks");
  for (const name of ["dev", "staging", "main"]) {
    assert.ok(
      contexts.some((c) => c.ruleset.toLowerCase().includes(name)),
      `no required checks found for ${name}`
    );
  }
});

test("every required check is defined by exactly one workflow job (#3522)", () => {
  const jobs = allJobChecks();
  const problems = [];
  for (const { ruleset, context } of requiredContexts()) {
    const defined = jobs.filter((job) => job.name === context);
    if (defined.length !== 1) {
      problems.push(
        `${ruleset}: "${context}" is defined by ${defined.length} job(s)` +
          (defined.length > 0
            ? `: ${defined.map((job) => `${job.file}#${job.job}`).join(", ")}`
            : "")
      );
    }
  }
  assert.deepEqual(problems, []);
});
