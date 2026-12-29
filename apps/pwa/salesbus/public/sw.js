// Keeps the app openable without internet: the page and its own files, nothing
// else. API calls go to another origin and never pass through here, so nothing the
// server said is ever in this cache: no name, price, stop or time.
//
// The same file in every app that uses it. Change packages/pwa-kit/scripts/shell-worker.js
// and run sync-shell-worker.mjs; its shell-worker.test.ts compares them.
//
// The page is asked from the network first, so a new version shows at the next
// opening; the phone's copy serves when there is no answer within a few seconds.

const CACHE = "pwa-shell-v3";
const OLD_SHELLS = ["bus-shell", "pwa-shell", "pwa-shell-v2"];
const PAGE = "/";
const PAGE_WAIT_MS = 4000;
const OWN_FILES = /(?:src|href)="(\/(?:_next\/static|icons|fonts)\/[^"]+)"/gu;
const FONT = "/fonts/manrope-latin-wght.woff2";

function isOwnFile(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/fonts/") ||
    url.pathname.startsWith("/icons/")
  );
}

/** Stores a page only once every file it names is stored too. */
async function keepPage(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  const files = [
    ...new Set([...html.matchAll(OWN_FILES)].map((match) => match[1])),
  ];
  const missing = [];
  for (const file of files) {
    if (!(await cache.match(file))) {
      missing.push(file);
    }
  }
  await cache.addAll(missing);
  // Keep the shell without the navigation's query.
  const shell = response.url.includes("?")
    ? new Response(response.body, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
      })
    : response;
  await cache.put(PAGE, shell);
  // Only the style sheet names the font, and an app may have none: the page is
  // readable without it.
  if (!(await cache.match(FONT))) {
    await cache.add(FONT).catch(() => undefined);
  }
  // Keep files from earlier pages here. Another tab may still be using them.
  // Clean up retired caches when a new worker takes over.
}

/** A page that came from here, not a sign-in gate or an error. */
function isPage(response) {
  return response.ok && !response.redirected && response.type === "basic";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    fetch(PAGE, { cache: "no-cache" })
      .then((response) => {
        if (!isPage(response)) {
          throw new Error("The page is not available");
        }
        return keepPage(response);
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all(OLD_SHELLS.map((name) => caches.delete(name))).then(() =>
      self.clients.claim()
    )
  );
});

async function openPage(event) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(PAGE);
  const network = fetch(event.request);
  event.waitUntil(
    network
      .then((response) =>
        isPage(response) ? keepPage(response.clone()) : undefined
      )
      .catch(() => undefined)
  );
  if (!kept) {
    return network;
  }
  const late = new Promise((resolve) => {
    setTimeout(() => resolve(kept), PAGE_WAIT_MS);
  });
  return Promise.race([network, late]).catch(() => kept);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }
  if (request.mode === "navigate") {
    if (url.pathname === PAGE) {
      event.respondWith(openPage(event));
    }
    return;
  }
  if (isOwnFile(url)) {
    event.respondWith(
      caches
        .open(CACHE)
        .then((cache) => cache.match(url.pathname))
        .then((kept) => kept ?? fetch(request))
    );
  }
});
