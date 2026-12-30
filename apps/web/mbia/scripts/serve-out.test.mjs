import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  containerHeaderEntries,
  headerEntries,
  listenPort,
  redirectEntries,
  redirectFor,
  resolveStaticFile,
  staysOnSite,
} from "./serve-out.mjs";

// Away from the development ports in docs/ports.md.
const STOP_PORT = 39_105;

test("listens on --port, then PORT, then 3005", () => {
  assert.equal(
    listenPort(["node", "serve-out.mjs", "--port", "3005"], {}),
    3005
  );
  assert.equal(listenPort(["node", "serve-out.mjs"], { PORT: "8080" }), 8080);
  assert.equal(listenPort(["node", "serve-out.mjs"], {}), 3005);
  assert.equal(
    listenPort(["node", "serve-out.mjs", "--port", "4000"], { PORT: "8080" }),
    4000
  );
});

const INVALID_PORT = /Invalid port/u;

test("refuses a port that is not a number in range", () => {
  assert.throws(
    () => listenPort(["node", "x", "--port", "abc"], {}),
    INVALID_PORT
  );
  assert.throws(
    () => listenPort(["node", "x"], { PORT: "70000" }),
    INVALID_PORT
  );
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "mbia-out-"));
  writeFileSync(path.join(root, "index.html"), "home");
  writeFileSync(path.join(root, "quickstart.html"), "quickstart");
  writeFileSync(path.join(root, "404.html"), "missing");
  mkdirSync(path.join(root, "appendix"));
  writeFileSync(path.join(root, "appendix", "index.html"), "appendix");
  mkdirSync(path.join(root, "_next"));
  writeFileSync(path.join(root, "_next", "app.js"), "js");
  writeFileSync(path.join(root, "secret.txt"), "outside-of-the-site");
  return root;
}

test("a trailing slash names the same page as the bare path", () => {
  const root = fixture();
  assert.equal(
    resolveStaticFile(root, "/quickstart/"),
    path.join(root, "quickstart.html")
  );
  assert.equal(
    resolveStaticFile(root, "/appendix/"),
    path.join(root, "appendix", "index.html")
  );
  assert.equal(resolveStaticFile(root, "/"), path.join(root, "index.html"));
});

test("maps / and /page to the exported HTML files", () => {
  const root = fixture();
  assert.equal(resolveStaticFile(root, "/"), path.join(root, "index.html"));
  assert.equal(
    resolveStaticFile(root, "/quickstart"),
    path.join(root, "quickstart.html")
  );
  assert.equal(
    resolveStaticFile(root, "/appendix/"),
    path.join(root, "appendix", "index.html")
  );
});

test("serves assets and ignores query strings", () => {
  const root = fixture();
  assert.equal(
    resolveStaticFile(root, "/_next/app.js?v=1"),
    path.join(root, "_next", "app.js")
  );
});

test("returns null for unknown paths and for paths that leave the export", () => {
  const root = fixture();
  assert.equal(resolveStaticFile(root, "/nothing-here"), null);
  assert.equal(resolveStaticFile(root, "/../secret.txt"), null);
  assert.equal(resolveStaticFile(root, "/%E0%A4%A"), null);
});

test("an old address forwards to the new page and keeps its query", () => {
  const redirects = redirectEntries("# comment\n/old/page /new/page 301\n");
  assert.equal(redirectFor(redirects, "/old/page"), "/new/page");
  assert.equal(redirectFor(redirects, "/old/page/"), "/new/page");
  assert.equal(redirectFor(redirects, "/old/page//"), "/new/page");
  const start = performance.now();
  redirectFor(redirects, `${"/".repeat(200_000)}x`);
  assert.ok(performance.now() - start < 1000);
  assert.equal(redirectFor(redirects, "/old/page?a=1"), "/new/page?a=1");
  assert.equal(
    redirectFor(redirects, "/old/page?a=1?b=2&c=/x?"),
    "/new/page?a=1?b=2&c=/x?"
  );
  assert.equal(redirectFor(redirects, "/old/pages"), null);
  assert.equal(redirectFor(redirects, "/"), null);
});

test("the old addresses forward with and without .html, only to this site", () => {
  const redirects = redirectEntries(
    readFileSync(new URL("../public/_redirects", import.meta.url), "utf8")
  );
  for (const [from, to] of redirects) {
    assert.ok(staysOnSite(to), from);
    if (!from.endsWith(".html")) {
      assert.equal(redirectFor(redirects, `${from}.html`), to);
    }
  }
  assert.equal(
    redirectFor(redirects, "/airports/lauriston.html?a=1"),
    "/airports/herbert-a-blaize?a=1"
  );
  for (const to of ["//example.com/x", "/\\example.com", "https://x.gd", ""]) {
    assert.equal(staysOnSite(to), false, to);
  }
  assert.equal(staysOnSite(undefined), false);
});

test("reads the indented header lines of _headers", () => {
  const entries = headerEntries(
    "/*\n  X-Frame-Options: DENY\n  Content-Security-Policy-Report-Only: default-src 'self'; img-src data:\n"
  );
  assert.deepEqual(entries, [
    ["X-Frame-Options", "DENY"],
    [
      "Content-Security-Policy-Report-Only",
      "default-src 'self'; img-src data:",
    ],
  ]);
});

test("the container leaves Traefik's security headers to Traefik, so each appears once", () => {
  const entries = headerEntries(
    "/*\n  Strict-Transport-Security: max-age=31536000\n  X-Frame-Options: DENY\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Permissions-Policy: camera=()\n  Content-Security-Policy-Report-Only: default-src 'self'\n"
  );
  assert.deepEqual(
    containerHeaderEntries(entries).map(([key]) => key),
    ["Content-Security-Policy-Report-Only"]
  );
});

test("stops at once on the stop signal, after finishing open requests", async () => {
  // As process 1 in a container Node ignores SIGTERM unless something handles
  // it, and each deploy then waited out the full 30-second stop limit.
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./serve-out.mjs", import.meta.url))],
    {
      env: { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(STOP_PORT) },
      stdio: "ignore",
    }
  );
  const exited = once(child, "exit");
  try {
    let answered = false;
    for (let attempt = 0; attempt < 100 && !answered; attempt += 1) {
      answered = await fetch(`http://127.0.0.1:${STOP_PORT}/`).then(
        () => true,
        () => false
      );
      if (!answered) await setTimeout(50);
    }
    assert.ok(answered, "the server never answered");
    child.kill("SIGTERM");
    // The kept-alive connection from fetch must not hold the server open.
    const [code, signal] = await Promise.race([
      exited,
      setTimeout(5000, ["still running", null]),
    ]);
    assert.equal(signal, null, "died from the signal instead of handling it");
    assert.equal(code, 0);
  } finally {
    child.kill("SIGKILL");
  }
});
