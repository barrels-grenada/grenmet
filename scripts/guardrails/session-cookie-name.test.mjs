// A deployed app names its session cookie `__Host-<name>`. Reading it by the
// bare name skips that protection: use `sessionTokenFrom` (@barrelsgd/auth).

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SOURCES = ["apps/*/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"];
const NOT_SOURCE = /\.(?:test|spec)\.tsx?$|\/(?:__tests__|gen|test)\//u;
const BARE_READ =
  /\.(?:get|has)\(\s*(?:(?:[\w$]+\.)*\w*(?:SESSION_COOKIE_NAME|[sS]essionCookieName)(?:\(\))?|["'`][\w-]*_session["'`])\s*[,)]/u;

test("the check catches a read by the bare name", () => {
  for (const source of [
    "request.cookies.get(env.HR_SESSION_COOKIE_NAME)?.value",
    "jar.has(config.sessionCookieName)",
    "cookies.get(getSessionCookieName())",
    '(await cookies()).get("admin_session")',
  ]) {
    assert.ok(BARE_READ.test(source), source);
  }
  for (const source of [
    "sessionTokenFrom(request.cookies, env.HR_SESSION_COOKIE_NAME)",
    "jar.get(hostCookieName(config.sessionCookieName))",
    "cookies.get(FLASH_COOKIE)",
  ]) {
    assert.ok(!BARE_READ.test(source), source);
  }
});

test("no code reads a session cookie by its bare name", () => {
  const files = globSync(SOURCES, { cwd: root }).filter(
    (file) => !(file.includes("node_modules") || NOT_SOURCE.test(file))
  );
  assert.ok(files.length > 0, "no source files found");
  const offenders = files.filter((file) =>
    BARE_READ.test(readFileSync(join(root, file), "utf8"))
  );
  assert.deepEqual(offenders, []);
});
