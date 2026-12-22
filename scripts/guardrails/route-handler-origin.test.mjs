// In a container, a route handler's `request.url` and `request.nextUrl.origin`
// are the server's bind address (0.0.0.0), not the public host. An address for a
// browser is built from `getRequestOrigin(request.headers)` (@barrelsgd/auth).

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FROM_REQUEST_ADDRESS =
  /new URL\([^;]*?,\s*(?:request|req)\.(?:url|nextUrl)\b|(?:request|req)\.nextUrl\.(?:origin|clone\(\))/u;

test("the pattern catches an address built from the request's own", () => {
  for (const source of [
    'new URL("/a", request.url)',
    "new URL(back,\n  req.nextUrl)",
    "mark(response, request.nextUrl.origin)",
    "const url = request.nextUrl.clone();",
  ]) {
    assert.match(source, FROM_REQUEST_ADDRESS);
  }
  assert.doesNotMatch("new URL(request.url).search", FROM_REQUEST_ADDRESS);
});

test("no route handler builds an address from the request's own", () => {
  const routes = globSync("apps/web/*/src/app/**/route.{ts,tsx}", {
    cwd: root,
  });
  assert.ok(routes.length > 0, "no route handlers found");
  const offenders = routes.filter((file) =>
    FROM_REQUEST_ADDRESS.test(readFileSync(join(root, file), "utf8"))
  );
  assert.deepEqual(offenders, []);
});
