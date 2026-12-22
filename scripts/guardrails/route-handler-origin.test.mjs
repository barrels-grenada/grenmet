// In a container, a request's `url` and `nextUrl` carry the server's bind
// address (0.0.0.0), not the public host. An address for a browser is built from
// `getRequestOrigin(request.headers)` (@barrelsgd/auth). Server code may read
// only the path and the query from them.
//
// Not scanned: other files under `src/app` (pages, layouts, server actions),
// `components` and `proxy.ts`. Review those by hand.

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
// Strings and escapes are matched first and kept, so a `/*` or `//` inside one
// does not start a comment.
const STRINGS_OR_COMMENTS =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\\.)|\/\*[\s\S]*?\*\/|\/\/.*/gu;

// Forms that are right wherever they appear.
const RIGHT_FORMS = [
  // Only the path or the query is read.
  /new URL\(_?(?:request|req)\.url(?:\s*\?\?\s*"[^"]*")?\)\.(?:pathname|search|searchParams)\b/gu,
  /\{\s*(?:pathname|search|searchParams)(?:,\s*(?:pathname|search|searchParams))*\s*\}\s*=\s*(?:new URL\(_?(?:request|req)\.url\)|_?(?:request|req)\.nextUrl)(?![\w.])/gu,
  /(?<![\w.$])_?(?:request|req)\.nextUrl\.(?:pathname|search|searchParams)\b/gu,
  // The outgoing API request the generated client failed on.
  /(?<![\w.$])error\.request\.url\b/gu,
  // The generated client's request config, not the incoming request.
  /(?<![\w.$])request\.url\.replace\(API_PREFIX\b/gu,
  // Carries over the query string only (apps/web/auth). The path argument is a
  // plain literal or name, so nothing else can hide in it.
  /legacyAccountRedirect\(\s*(?:"[^"\n]*"|`[^`]*`|[\w$]+),\s*_?(?:request|req)\.url,?\s*\)/gu,
];

// Other uses that are right, each in one file.
const ALLOWED = {
  // Reads the scheme, for plain-http development; production never gets here.
  "apps/web/ops/src/lib/action-route.ts":
    /new URL\(request\.url\)\.protocol\b/gu,
};

const FROM_REQUEST = [
  // request.url, request?.nextUrl, request.clone().url, ctx.request.url
  /(?<![\w$])_?(?:request|req)(?:\??\.clone\(\))?\??\.(?:url|nextUrl)\b/u,
  // const { url } = request
  /\{[^{}]*\b(?:url|nextUrl)\b[^{}]*\}\s*=\s*_?(?:request|req)(?![\w$.(])/u,
  // ({ url }: Request)
  /\(\s*\{[^{}]*\b(?:url|nextUrl)\b[^{}]*\}\s*:\s*(?:Next)?Request\b/u,
  // request["url"]
  /(?<![\w$])_?(?:request|req)(?:\?\.)?\[\s*["'](?:url|nextUrl)["']\s*\]/u,
];

function usesRequestAddress(source, allowed) {
  let rest = source.replace(STRINGS_OR_COMMENTS, "$1");
  for (const form of allowed ? [...RIGHT_FORMS, allowed] : RIGHT_FORMS) {
    rest = rest.replace(form, "");
  }
  return FROM_REQUEST.some((pattern) => pattern.test(rest));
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
    "const { url } = request;",
    "const { nextUrl } = request;",
    "request?.url",
    "request.clone().url",
    "_request.url",
    "ctx.request.url",
    "function GET({ url }: Request) {}",
    "({ method, nextUrl }: NextRequest) => method",
    'request["url"]',
    "req?.['nextUrl']",
    'const a = { Accept: "*/*" }; go(request.url); /* end */',
    'fetch("https://a.test", request.url)',
    "legacyAccountRedirect(new URL(request.url).origin, request.url)",
    'legacyAccountRedirect(build("/a", request.url), request.url)',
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
    "new Request(error.request.url)",
    "go(); // not request.url",
    "/* not\n request.url */",
    'return legacyAccountRedirect("/apps", request.url);',
    "legacyAccountRedirect(\n  `/organisations/venues`,\n  request.url\n)",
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
