import assert from "node:assert/strict";
import test from "node:test";
import { baseImageNote } from "./check-vulnerabilities.mjs";

const SCOPE = "apps/web/account/Dockerfile#runner";
const FIX = "https://github.com/o/r/pull/4355";

test("a PR that does not touch the Dockerfile is told the finding is the base image's", () => {
  const note = baseImageNote(SCOPE, ["apps/web/account/src/a.ts"], FIX);
  assert.ok(note.startsWith("base-image finding, not your change"));
  assert.ok(note.includes(FIX));
  assert.ok(note.includes("apps/web/account/Dockerfile"));
});

test("with no open fix PR it says how to get one", () => {
  const note = baseImageNote(SCOPE, [], "");
  assert.ok(note.includes("no open agent/image-patch-* PR"));
  assert.ok(note.includes("image-scan-daily.yml"));
});

test("a PR that changes the Dockerfile, or an unknown diff, gets no note", () => {
  assert.equal(baseImageNote(SCOPE, ["apps/web/account/Dockerfile"], FIX), "");
  assert.equal(baseImageNote(SCOPE, null, FIX), "");
});
