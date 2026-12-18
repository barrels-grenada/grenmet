import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  baseImageNote,
  lookupNote,
  onlyOsFindings,
} from "./check-vulnerabilities.mjs";

const SCOPE = "apps/web/account/Dockerfile#runner";
const FIX = "https://github.com/o/r/pull/4355";
const TOKEN_BREAK = /[\s;]+/u;

test("a PR that does not touch the Dockerfile is told the finding is the base image's", () => {
  const note = baseImageNote(SCOPE, ["apps/web/account/src/a.ts"], FIX);
  assert.ok(note.startsWith("base-image finding, not your change"));
  assert.ok(note.split(TOKEN_BREAK).some((token) => token === FIX));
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

const report = (cls) => ({ Results: [{ Target: "t", Class: cls }] });
const item = { target: "t" };

test("only OS-package findings count as base-image findings", () => {
  assert.equal(onlyOsFindings(report("os-pkgs"), [item]), true);
  assert.equal(onlyOsFindings(report("lang-pkgs"), [item]), false);
  assert.equal(onlyOsFindings(report("os-pkgs"), []), false);
  assert.equal(
    onlyOsFindings(
      {
        Results: [
          { Target: "t", Class: "os-pkgs" },
          { Target: "u", Class: "lang-pkgs" },
        ],
      },
      [item, { target: "u" }]
    ),
    false
  );
});

test("the fix PR lookup filters like the daily scan and needs the App slug", () => {
  const dir = mkdtempSync(join(tmpdir(), "vuln-"));
  const eventPath = join(dir, "event.json");
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 7 } }));
  const env = {
    GITHUB_REPOSITORY: "o/r",
    GH_TOKEN: "x",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: eventPath,
    IMAGE_FIX_APP_SLUG: "image-fix",
  };
  const calls = [];
  const read = (args) => {
    calls.push(args);
    return args[0] === "api" ? "a.ts\n" : "https://x/pull/9\n";
  };
  const note = lookupNote(SCOPE, env, read);
  assert.ok(note.includes("https://x/pull/9"));
  const jq = calls.find((c) => c[0] === "pr").at(-1);
  assert.ok(jq.includes("isCrossRepository == false"));
  assert.ok(jq.includes('"app/image-fix"'));
  assert.ok(jq.includes("[0-9]{4}-[0-9]{2}-[0-9]{2}$"));
  const none = lookupNote(SCOPE, { ...env, IMAGE_FIX_APP_SLUG: "" }, read);
  assert.ok(!none.includes("https://x/pull/9"));
  assert.ok(none.includes("no open"));
  const evil = lookupNote(
    SCOPE,
    { ...env, IMAGE_FIX_APP_SLUG: 'a" or 1' },
    read
  );
  assert.ok(!evil.includes("https://x/pull/9"));
});
