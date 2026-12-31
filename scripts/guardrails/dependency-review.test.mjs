// Pins the dependency review job (#2352): pinned SHAs, read-only token, a
// severity gate and a licence allowlist.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const raw = readFileSync(
  new URL("../../.github/workflows/dependency-review.yml", import.meta.url),
  "utf8"
);
// Comments never count: a commented-out setting must not satisfy a pin.
const workflow = raw
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");

const USES = /^\s*-?\s*uses:\s*(\S+)/gmu;
const PINNED = /^[\w./-]+@[0-9a-f]{40}$/u;
const ACTION_REF =
  "actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec";
const NO_TOKEN_SCOPES = /^permissions: \{\}$/mu;
const CONTENTS_READ = /^ {6}contents: read$/mu;
const ANY_WRITE = /:\s*["']?(?:write|write-all)["']?\s*$/mu;
const WRITE_ALL = /write-all/u;
const PR_INTO_DEV = /pull_request:\n {4}branches: \[dev\]/u;
const PR_TARGET = /pull_request_target/u;
const MERGE_QUEUE = /^ {2}merge_group:\n {4}types: \[checks_requested\]$/mu;
const SEVERITY = /^\s*fail-on-severity: high\s*$/mu;
const WARN_ONLY_TRUE = /warn-only:\s*["']?true/iu;
const LICENSE_CHECK_OFF = /license-check:\s*["']?false/iu;
const DENY_LICENSES = /deny-licenses:/u;
const ALLOW_LINE = /^\s*allow-licenses:\s*(.+?)\s*$/mu;
const ALLOW_DEPS_LINE = /^\s*allow-dependencies-licenses:\s*(.+?)\s*$/mu;
const COMMA = /\s*,\s*/u;
const ALLOWED = [
  "0BSD",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "Artistic-1.0-Perl",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-2-Clause-Views",
  "BSD-3-Clause",
  "CC0-1.0",
  "CC-BY-4.0",
  "CECILL-B",
  "CNRI-Python",
  "EUPL-1.2",
  "HPND-Markus-Kuhn",
  "ISC",
  "LGPL-2.0",
  "LGPL-2.0-only",
  "LGPL-2.0-or-later",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "MIT",
  "MIT-0",
  "MIT-CMU",
  "MPL-1.1",
  "MPL-2.0",
  "OFL-1.1",
  "PSF-2.0",
  "Python-2.0",
  "Python-2.0.1",
  "Ruby",
  "Unlicense",
  "WTFPL",
  "Zlib",
  "ZPL-2.1",
];
const EXCEPTED = [
  "pkg:npm/%40apidevtools/json-schema-ref-parser",
  "pkg:npm/json-schema-typed",
  "pkg:npm/robust-predicates",
  "pkg:npm/sentry",
  "pkg:npm/unicode-match-property-value-ecmascript",
  "pkg:pypi/aiohappyeyeballs",
  "pkg:pypi/arcosparse",
  "pkg:pypi/django-celery-beat",
  "pkg:pypi/matplotlib",
  "pkg:pypi/mmh3",
  "pkg:pypi/protobuf",
  "pkg:pypi/pycryptodome",
  "pkg:pypi/pymetdecoder",
  "pkg:pypi/satpy",
  "pkg:pypi/windrose",
];
const STRONG_COPYLEFT = /^(?:A?GPL|SSPL)-/u;

const EXPRESSION = / (?:AND|OR) /u;
const PACKAGE_NAME = /^\s*name = "([^"]+)"/u;
const NOT_RUNTIME = /\[package\.(?:dev-dependencies|metadata)/u;
const DEPENDENCY = /\{ name = "([^"]+)"/gu;
const DEPLOYED_MEMBERS = [
  "fast-back",
  "gms-ingest",
  "gnc-collector",
  "sutron-collector",
  "wxwatch",
];
const UNDEPLOYED_ONLY = ["django-celery-beat", "satpy"];
const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const notices = read("docs/legal/third-party-notices.md");
const uvLock = read("uv.lock");

const list = (re) =>
  (workflow.match(re)?.[1] ?? "").split(COMMA).filter(Boolean);

test("the licence action is pinned to the exact reviewed SHA", () => {
  const refs = [...workflow.matchAll(USES)].map((m) => m[1]);
  assert.ok(refs.includes(ACTION_REF));
  for (const ref of refs) {
    assert.match(ref, PINNED, ref);
  }
});

test("token is read-only and the trigger is pull_request into dev", () => {
  assert.match(workflow, NO_TOKEN_SCOPES);
  assert.match(workflow, CONTENTS_READ);
  assert.doesNotMatch(workflow, ANY_WRITE);
  assert.doesNotMatch(workflow, WRITE_ALL);
  assert.match(workflow, PR_INTO_DEV);
  assert.doesNotMatch(workflow, PR_TARGET);
});

test("it reports in the merge queue, so it can be a required check", () => {
  assert.match(workflow, MERGE_QUEUE);
});

test("the gate cannot be softened", () => {
  assert.match(workflow, SEVERITY);
  assert.doesNotMatch(workflow, WARN_ONLY_TRUE);
  assert.doesNotMatch(workflow, LICENSE_CHECK_OFF);
});

test("licences are an allowlist, never the deprecated deny list", () => {
  assert.doesNotMatch(workflow, DENY_LICENSES);
  assert.deepEqual(list(ALLOW_LINE), ALLOWED);
  for (const id of list(ALLOW_LINE)) {
    assert.doesNotMatch(id, STRONG_COPYLEFT);
  }
});

test("only the listed packages skip the licence check, each documented", () => {
  assert.deepEqual(list(ALLOW_DEPS_LINE), EXCEPTED);
  for (const purl of EXCEPTED) {
    const name = decodeURIComponent(purl.slice(purl.indexOf("/") + 1));
    assert.ok(notices.includes(`| \`${name}\` |`), name);
  }
});

// The whole workflow, comments and blank lines aside. Any added key (a run
// condition, an error override, another action input or trigger filter) can let
// the job pass without checking, so every change to it is made here too.
const EXPECTED = `name: Dependency review
on:
  pull_request:
    branches: [dev]
  merge_group:
    types: [checks_requested]
permissions: {}
concurrency:
  group: dependency-review-\${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  dependency-review:
    name: Dependency review
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec # v5.0.1
        with:
          fail-on-severity: high
          allow-licenses: ${ALLOWED.join(", ")}
          allow-dependencies-licenses: ${EXCEPTED.join(", ")}
          comment-summary-in-pr: never`;

test("the job has exactly the reviewed configuration", () => {
  assert.equal(
    workflow
      .split("\n")
      .filter((line) => line.trim())
      .join("\n"),
    EXPECTED
  );
});

test("the allowlist holds single identifiers, each stated in the notices", () => {
  for (const id of ALLOWED) {
    assert.doesNotMatch(id, EXPRESSION);
    assert.ok(notices.includes(`\`${id}\``), id);
  }
});

// Names of every package a workspace member installs at run time, from uv.lock.
// Development groups and the metadata table are left out.
function runtimeClosure(member) {
  const graph = new Map();
  for (const block of uvLock.split("[[package]]").slice(1)) {
    const name = block.match(PACKAGE_NAME)?.[1];
    const runtime = block.split(NOT_RUNTIME)[0];
    const needs = [...runtime.matchAll(DEPENDENCY)].map((m) => m[1]);
    graph.set(name, [...(graph.get(name) ?? []), ...needs]);
  }
  assert.ok(graph.has(member), member);
  const seen = new Set();
  const queue = [member];
  while (queue.length > 0) {
    const name = queue.pop();
    if (!seen.has(name)) {
      seen.add(name);
      queue.push(...(graph.get(name) ?? []));
    }
  }
  return seen;
}

test("packages excepted for where they are used stay out of deployed code", () => {
  // Positive control: the reader follows a dependency of a dependency.
  assert.ok(runtimeClosure("fast-back").has("arcosparse"));
  for (const member of DEPLOYED_MEMBERS) {
    const installed = runtimeClosure(member);
    for (const name of UNDEPLOYED_ONLY) {
      assert.ok(!installed.has(name), `${name} reaches ${member}`);
    }
  }
});
