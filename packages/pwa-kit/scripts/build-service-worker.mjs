#!/usr/bin/env node
// Run from the app folder after the static export. Only writes out/sw.js.
import { createHash } from "node:crypto";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (typeof import.meta.main !== "boolean") {
  throw new Error(`Requires Node.js 24.2 or later; found ${process.version}`);
}

// Cloudflare Pages serves index.html and 404.html at their clean addresses.
const PAGES = { "/": "index.html", "/404": "404.html" };
const LABEL = /^\/a\/[^/]{1,100}\/?$/u;
const PUBLIC_FILES = [
  "manifest.webmanifest",
  "fonts/manrope-latin-wght.woff2",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "zxing/zxing_reader.wasm",
];

// This function is copied into the worker. It can use only its arguments
// and browser APIs. An update waits for the open tabs to close by default.
function serviceWorker(scope, version, assets, label) {
  const prefix = "pwa-kit-shell-";
  const cacheName = `${prefix}${version}`;

  async function install() {
    const cache = await scope.caches.open(cacheName);
    // A redirect or different bytes fail the entire install.
    await cache.addAll(
      Object.entries(assets).map(
        ([path, integrity]) =>
          new Request(new URL(path, scope.location.origin), {
            cache: "reload",
            integrity,
            redirect: "error",
          })
      )
    );
  }

  async function removeOldShells() {
    for (const name of await scope.caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) {
        await scope.caches.delete(name);
      }
    }
  }

  function shellPath(request) {
    const url = new URL(request.url);
    // Sign-in returns to / with a query. Never match it to the clean page.
    if (
      request.method !== "GET" ||
      url.origin !== scope.location.origin ||
      url.search ||
      request.headers.has("Authorization")
    ) {
      return null;
    }
    const path = url.pathname;
    if (request.mode === "navigate") {
      // The 404 page reads the original label from location.pathname. The
      // token is never a cache key and the home page would lose it.
      if (label.test(path)) {
        return "/404";
      }
      return path === "/" ? path : null;
    }
    return path !== "/" && path !== "/404" && Object.hasOwn(assets, path)
      ? path
      : null;
  }

  async function fromShell(path, request) {
    try {
      const response = await scope.caches.match(path, { cacheName });
      if (response) {
        return response;
      }
    } catch {
      // Storage can become unavailable after installation.
    }
    return scope.fetch(request);
  }

  scope.addEventListener("install", (event) => event.waitUntil(install()));
  scope.addEventListener("activate", (event) =>
    event.waitUntil(removeOldShells())
  );
  scope.addEventListener("fetch", (event) => {
    const path = shellPath(event.request);
    if (path) {
      event.respondWith(fromShell(path, event.request));
    }
  });
}

export function buildServiceWorker(appDir) {
  const out = join(appDir, "out");
  const chunks = globSync(["_next/static/**/*.js", "_next/static/**/*.css"], {
    cwd: out,
  }).sort();
  if (!chunks.some((file) => file.endsWith(".js"))) {
    throw new Error("Missing exported scripts in out/_next/static");
  }
  const files = { ...PAGES };
  for (const file of [...PUBLIC_FILES, ...chunks]) {
    files[`/${file}`] = file;
  }
  const assets = {};
  for (const [path, file] of Object.entries(files)) {
    const bytes = readFileSync(join(out, file));
    const digest = createHash("sha256").update(bytes).digest("base64");
    assets[path] = `sha256-${digest}`;
  }
  const manifest = JSON.stringify(assets);
  const version = createHash("sha256").update(manifest).digest("hex");
  writeFileSync(
    join(out, "sw.js"),
    `(${serviceWorker})(self, "${version}", ${manifest}, ${LABEL});\n`
  );
}

if (import.meta.main) {
  buildServiceWorker(process.cwd());
}
