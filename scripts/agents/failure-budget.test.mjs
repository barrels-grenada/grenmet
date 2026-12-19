import assert from "node:assert/strict";
import { mkdtempSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BUDGET,
  commandKey,
  failureSignature,
  failureText,
  handle,
  isCheckCommand,
  privateDir,
} from "./failure-budget.mjs";

const PYTEST_FAIL = `
============ FAILURES ============
FAILED tests/test_eregister_send.py::test_wis2_needs_accepted - AssertionError: 409 != 201
1 failed, 41 passed in 3.21s
`;
const PYTEST_FAIL_LATER = PYTEST_FAIL.replace("3.21s", "4.87s");
const PYTEST_OTHER_FAIL = `
FAILED tests/test_eregister_send.py::test_email_needs_bufr - KeyError: 'bufr'
1 failed, 41 passed in 3.40s
`;

const TWICE = /failed twice with the same error/u;
const PROPOSED_FIX = /proposed fix/u;

const freshDir = () => mkdtempSync(join(tmpdir(), "failure-budget-test-"));
const failure = (command, error, session = "s1") => ({
  hook_event_name: "PostToolUseFailure",
  session_id: session,
  tool_name: "Bash",
  tool_input: { command },
  error,
});
const success = (command, session = "s1") => ({
  hook_event_name: "PostToolUse",
  session_id: session,
  tool_name: "Bash",
  tool_input: { command },
  tool_response: { stdout: "41 passed", stderr: "" },
});

test("recognises test, type and lint commands, not everything", () => {
  for (const command of [
    "uv run pytest tests/test_eregister_send.py -q",
    "heavy pnpm type-check",
    "node --test scripts/guardrails/context-budget.test.mjs",
    "turbo run test --filter=@barrelsgd/ui",
    "cd apps/api/fastapi && ./scripts/lint.sh",
    "pnpm exec vitest run src/a.test.ts",
  ]) {
    assert.ok(isCheckCommand(command), command);
  }
  for (const command of [
    "git status",
    "ls -la",
    "cat AGENTS.md",
    "gh pr view 1",
  ]) {
    assert.ok(!isCheckCommand(command), command);
  }
});

test("the same check run two ways has one key", () => {
  assert.equal(
    commandKey("cd apps/api/fastapi && FOO=1 heavy uv run pytest  tests/x.py"),
    commandKey("uv run pytest tests/x.py")
  );
});

test("timings do not change the signature; a different error does", () => {
  assert.equal(
    failureSignature(PYTEST_FAIL),
    failureSignature(PYTEST_FAIL_LATER)
  );
  assert.notEqual(
    failureSignature(PYTEST_FAIL),
    failureSignature(PYTEST_OTHER_FAIL)
  );
});

test("failure text comes from a failure event or a non-zero exit code", () => {
  assert.equal(failureText(failure("pytest", "boom")), "boom");
  assert.equal(failureText(success("pytest")), null);
  assert.equal(
    failureText({ tool_response: { exit_code: 1, stdout: "a", stderr: "b" } }),
    "a\nb"
  );
});

test(`the ${BUDGET}nd identical failure trips the budget, the 1st does not`, () => {
  const dir = freshDir();
  const command = "uv run pytest tests/test_eregister_send.py";
  assert.equal(handle(failure(command, PYTEST_FAIL), dir), null);
  const message = handle(failure(command, PYTEST_FAIL_LATER), dir);
  assert.match(message, TWICE);
  assert.match(message, PROPOSED_FIX);
});

test("a different error starts the count again", () => {
  const dir = freshDir();
  const command = "uv run pytest tests/test_eregister_send.py";
  assert.equal(handle(failure(command, PYTEST_FAIL), dir), null);
  assert.equal(handle(failure(command, PYTEST_OTHER_FAIL), dir), null);
  assert.notEqual(handle(failure(command, PYTEST_OTHER_FAIL), dir), null);
});

test("a pass clears the count", () => {
  const dir = freshDir();
  const command = "uv run pytest tests/test_eregister_send.py";
  handle(failure(command, PYTEST_FAIL), dir);
  handle(success(command), dir);
  assert.equal(handle(failure(command, PYTEST_FAIL), dir), null);
});

test("sessions and non-check commands are kept apart", () => {
  const dir = freshDir();
  const command = "uv run pytest tests/test_eregister_send.py";
  handle(failure(command, PYTEST_FAIL, "a"), dir);
  assert.equal(handle(failure(command, PYTEST_FAIL, "b"), dir), null);
  handle(failure("git push", "rejected"), dir);
  assert.equal(handle(failure("git push", "rejected"), dir), null);
});

test("state is private to the user and a symlinked folder is refused", () => {
  const base = freshDir();
  const dir = join(base, "state");
  handle(failure("uv run pytest tests/x.py", PYTEST_FAIL), dir);
  assert.equal(statSync(dir).mode % 0o1000, 0o700);
  const link = join(base, "link");
  symlinkSync(dir, link);
  assert.throws(() => privateDir(link));
});
