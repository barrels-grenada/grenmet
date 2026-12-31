// Run: node --test packages/pwa-kit/scripts/build-service-worker.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildServiceWorker } from "./build-service-worker.mjs";

const ORIGIN = "https://192.0.2.1";
const SCRIPT = "/_next/static/chunks/app.js";
const ASSETS = [
  SCRIPT,
  "/_next/static/chunks/app.css",
  "/manifest.webmanifest",
  "/fonts/manrope-latin-wght.woff2",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/zxing/zxing_reader.wasm",
];

function app(t) {
  const dir = mkdtempSync(join(tmpdir(), "shell-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of [
    "/index.html",
    "/404.html",
    ...ASSETS,
    "/_headers",
    "/index.txt",
    "/_next/static/chunks/app.js.map",
    "/api/work.json",
    "/sign-in/index.html",
    "/photos/proof.png",
    "/icons/other.png",
    "/queue.js",
  ]) {
    const file = join(dir, "out", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, path);
  }
  return dir;
}

// Exercise the emitted script. Only the install handler writes to the cache.
async function worker(dir, { refuseReads = false } = {}) {
  buildServiceWorker(dir);
  const source = readFileSync(join(dir, "out/sw.js"), "utf8");
  const handlers = new Map();
  const stored = new Map();
  const names = new Set(["pwa-kit-shell-old", "unrelated"]);
  let name;
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type, handler) => handlers.set(type, handler),
    fetch: (request) => request.url,
    caches: {
      keys: () => [...names],
      delete: (key) => names.delete(key),
      open(cacheName) {
        name = cacheName;
        names.add(name);
        return {
          addAll(requests) {
            for (const request of requests) {
              const url = new URL(request.url);
              assert.equal(url.origin, ORIGIN);
              assert.equal(url.search, "");
              assert.equal(request.redirect, "error");
              assert.ok(request.integrity.startsWith("sha256-"));
              stored.set(url.pathname, request);
            }
          },
        };
      },
      match(path, options) {
        if (refuseReads) {
          throw new Error("Storage unavailable");
        }
        assert.equal(options.cacheName, name);
        return stored.get(path);
      },
    },
  };
  runInNewContext(source, { self: scope, Request, URL });
  const event = { waitUntil: (promise) => promise };
  await handlers.get("install")(event);
  assert.ok(names.has("pwa-kit-shell-old"));
  await handlers.get("activate")(event);
  assert.deepEqual([...names], ["unrelated", name]);

  function request(path, options = {}) {
    let answer;
    handlers.get("fetch")({
      request: {
        url: new URL(path, ORIGIN).href,
        method: "GET",
        headers: new Headers(),
        mode: "cors",
        ...options,
      },
      respondWith(promise) {
        answer = promise;
      },
    });
    return answer;
  }
  return { name, request, stored };
}

test("precaches_only_public_shell_files", async (t) => {
  const { request, stored } = await worker(app(t));
  assert.deepEqual([...stored.keys()].sort(), ["/", "/404", ...ASSETS].sort());
  assert.equal(await request("/", { mode: "navigate" }), stored.get("/"));
  for (const path of ASSETS) {
    assert.equal(await request(path), stored.get(path));
  }
});

test("bypasses_api_and_sign_in_requests", async (t) => {
  const { request } = await worker(app(t));
  for (const path of [
    "/api/v1/janitorial/me/visits",
    "/storage/uploads",
    "/sign-in",
    "/?code=one&state=two",
    "/?error=denied",
    "/?state=two",
    "/a/token?code=one",
    "/sw.js",
    "/photos/proof.png",
    "https://192.0.2.2/",
  ]) {
    assert.equal(request(path), undefined, path);
    assert.equal(request(path, { mode: "navigate" }), undefined, path);
  }
  assert.equal(request(SCRIPT, { method: "POST" }), undefined);
  assert.equal(request(`${SCRIPT}?state=two`), undefined);
  assert.equal(request(`https://192.0.2.2${SCRIPT}`), undefined);
  const headers = new Headers({ Authorization: "Bearer test" });
  assert.equal(request(SCRIPT, { headers }), undefined);
});

test("preserves_label_navigation", async (t) => {
  const { request, stored } = await worker(app(t));
  const label = "/a/token-1";
  const page = await request(label, { mode: "navigate" });
  assert.equal(page, stored.get("/404"));
  const digest = createHash("sha256").update("/404.html").digest("base64");
  assert.equal(page.integrity, `sha256-${digest}`);
  assert.equal(request(label), undefined);
  const tooLong = `/a/${"x".repeat(101)}`;
  assert.equal(request(tooLong, { mode: "navigate" }), undefined);
  assert.equal(stored.has(label), false);
});

test("cache misses and failures use the original request", async (t) => {
  const dir = app(t);
  const { request, stored } = await worker(dir);
  stored.delete("/404");
  const label = "/a/token-1";
  assert.equal(await request(label, { mode: "navigate" }), `${ORIGIN}${label}`);
  const refused = await worker(dir, { refuseReads: true });
  assert.equal(await refused.request(SCRIPT), `${ORIGIN}${SCRIPT}`);
});

test("changes_cache_version_when_assets_change", async (t) => {
  const dir = app(t);
  const first = await worker(dir);
  writeFileSync(join(dir, "out/queue.js"), "different");
  assert.equal((await worker(dir)).name, first.name);
  writeFileSync(join(dir, "out", SCRIPT), "different");
  assert.notEqual((await worker(dir)).name, first.name);
});
