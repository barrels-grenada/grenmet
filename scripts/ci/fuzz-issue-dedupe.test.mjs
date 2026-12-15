// The nightly write fuzz must comment on an open issue for the same operation
// instead of filing a duplicate (#3972; #3871 vs #3962). The test runs the real
// Python embedded in fuzz-writes.yml against a fake `gh` that keeps issues in a file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const WORKFLOW = readFileSync(
  new URL("../../.github/workflows/fuzz-writes.yml", import.meta.url),
  "utf8"
);
const EMBEDDED = /python3 - <<'PY'\n([\s\S]*?)\n\s*PY\n/u;
const INDENT = /^ {10}/gmu;

const FAKE_GH = `#!/usr/bin/env python3
import json, os, sys
path = os.environ["FAKE_STATE"]
state = json.load(open(path))
a = sys.argv[1:]
if a[:2] == ["issue", "list"]:
    print(json.dumps([{"number": i["number"], "title": i["title"]} for i in state["issues"]]))
elif a[:2] == ["issue", "comment"]:
    state["comments"].append({"number": int(a[2]), "body": a[a.index("--body") + 1]})
elif a[:2] == ["issue", "create"]:
    n = 100 + len(state["issues"])
    state["issues"].append({"number": n, "title": a[a.index("--title") + 1]})
    print("https://github.com/o/r/issues/%d" % n)
json.dump(state, open(path, "w"))
`;

function junit(operations) {
  const cases = operations
    .map(
      (op) =>
        `<testcase name="test_x[${op}]"><failure message="boom"/></testcase>`
    )
    .join("");
  return `<testsuite>${cases}</testsuite>`;
}

function night(dir, operations, runId) {
  mkdirSync(join(dir, "results"), { recursive: true });
  writeFileSync(join(dir, "results", "pytest.xml"), junit(operations));
  const result = spawnSync("python3", ["-I", "-c", script()], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      FAKE_STATE: join(dir, "state.json"),
      RUN_URL: `https://example.test/runs/${runId}`,
      MAX_ISSUES: "5",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
}

function script() {
  const match = EMBEDDED.exec(WORKFLOW);
  assert.ok(match, "fuzz-writes.yml no longer embeds the issue filer");
  return match[1].replace(INDENT, "");
}

test("a second failing night comments on the open issue instead of filing another", () => {
  const dir = mkdtempSync(join(tmpdir(), "fuzz-dedupe-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), FAKE_GH);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({ issues: [], comments: [] })
  );
  const op = "PATCH /api/v1/auth/users/me";

  const first = night(dir, [op], 1);
  assert.equal(first.issues.length, 1);
  assert.equal(first.issues[0].title, `fuzz(api): write fuzz 5xx on ${op}`);
  assert.equal(first.comments.length, 0);

  const second = night(dir, [op], 2);
  assert.equal(second.issues.length, 1, "no duplicate issue");
  assert.equal(second.comments.length, 1);
  assert.equal(second.comments[0].number, first.issues[0].number);
  assert.match(second.comments[0].body, /runs\/2/u);

  const third = night(dir, [op, "POST /api/v1/other"], 3);
  assert.equal(third.issues.length, 2, "a new operation still files an issue");
  assert.equal(third.comments.length, 2);
});
