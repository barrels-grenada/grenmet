// In a container, a request's `url` and `nextUrl` carry the server's bind
// address (0.0.0.0), not the public host. An address for a browser is built from
// `getRequestOrigin(request.headers)` (@barrelsgd/auth). Server code may read
// only the path and the query from them.

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SOURCES = [
  "apps/web/*/src/app/**/route.{ts,tsx}",
  "apps/web/*/src/lib/**/*.{ts,tsx}",
  "packages/*/src/**/*.{ts,tsx}",
];
const NOT_SOURCE = /\.(?:test|spec)\.tsx?$|\/(?:__tests__|gen|test)\//u;
const COMMENTS = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu;

// Forms that are right wherever they appear.
const RIGHT_FORMS = [
  // Only the path or the query is read.
  /new URL\((?:request|req)\.url(?:\s*\?\?\s*"[^"]*")?\)\.(?:pathname|search|searchParams)\b/gu,
  /\{\s*(?:pathname|search|searchParams)(?:,\s*(?:pathname|search|searchParams))*\s*\}\s*=\s*(?:new URL\((?:request|req)\.url\)|(?:request|req)\.nextUrl)(?![\w.])/gu,
  /(?<![\w.$])(?:request|req)\.nextUrl\.(?:pathname|search|searchParams)\b/gu,
  // The generated client's request config, not the incoming request.
  /(?<![\w.$])request\.url\.replace\(API_PREFIX\b/gu,
  // Carries over the query string only (apps/web/auth).
  /legacyAccountRedirect\([^;]*?,\s*request\.url,?\s*\)/gu,
];

// Other uses that are right, each in one file.
const ALLOWED = {
  // `url` is read for its query only.
  "apps/web/cms/src/app/api/public/articles/route.ts":
    /const url = new URL\(request\.url\);/gu,
  "apps/web/cms/src/app/api/public/questions/route.ts":
    /const url = new URL\(request\.url\);/gu,
  // Reads the scheme, for plain-http development; production never gets here.
  "apps/web/ops/src/lib/action-route.ts":
    /new URL\(request\.url\)\.protocol\b/gu,
};

const FROM_REQUEST = /(?<![\w.$])(?:request|req)\.(?:url|nextUrl)\b/u;

function usesRequestAddress(source, allowed) {
  let rest = source.replace(COMMENTS, "");
  for (const form of allowed ? [...RIGHT_FORMS, allowed] : RIGHT_FORMS) {
    rest = rest.replace(form, "");
  }
  return FROM_REQUEST.test(rest);
}

test("the check catches every way of using the request's own address", () => {
  for (const source of [
    'new URL("/a", request.url)',
    "new URL(back,\n  req.nextUrl)",
    "new URL(request.url).origin",
    "Response.redirect(request.url)",
    "NextResponse.redirect(request.nextUrl)",
    "mark(response, request.nextUrl.origin)",
    "const host = request.nextUrl.host;",
    "const href = request.nextUrl.href;",
    "const url = request.nextUrl.clone();",
    "build(request.nextUrl)",
    "const { origin } = request.nextUrl;",
  ]) {
    assert.ok(usesRequestAddress(source), source);
  }
});

test("reading only the path or the query is allowed", () => {
  for (const source of [
    'new URL(request.url).searchParams.get("a")',
    "const { searchParams } = new URL(request.url);",
    "const { pathname, search } = request.nextUrl;",
    "request.nextUrl.searchParams.get(name)",
    "// not request.url",
  ]) {
    assert.ok(!usesRequestAddress(source), source);
  }
});

test("no server code builds an address from the request's own", () => {
  const files = globSync(SOURCES, { cwd: root }).filter(
    (file) => !(file.includes("node_modules") || NOT_SOURCE.test(file))
  );
  assert.ok(files.length > 0, "no source files found");
  const offenders = files.filter((file) =>
    usesRequestAddress(readFileSync(join(root, file), "utf8"), ALLOWED[file])
  );
  assert.deepEqual(offenders, []);
});
