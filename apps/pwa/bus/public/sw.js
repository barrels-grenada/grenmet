// Keeps Bus openable without signal: the page and its own files, nothing else.
// API calls go to another origin and never pass through here, so no run, time
// or name is ever in this cache.
//
// The page is asked from the network first, so a new version shows at the next
// opening; the phone's copy serves when there is no answer within a few seconds.

const CACHE = "bus-shell";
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
    FONT,
    ...new Set([...html.matchAll(OWN_FILES)].map((match) => match[1])),
  ];
  const missing = [];
  for (const file of files) {
    if (!(await cache.match(file))) {
      missing.push(file);
    }
  }
  await cache.addAll(missing);
  await cache.put(PAGE, response);
  // Files of older versions are dropped once the new page is complete.
  const wanted = new Set([PAGE, ...files]);
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url);
    if (!wanted.has(pathname)) {
      await cache.delete(request);
    }
  }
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
  event.waitUntil(self.clients.claim());
});

async function openPage(event) {
  const kept = await caches.match(PAGE);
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
      caches.match(url.pathname).then((kept) => kept ?? fetch(request))
    );
  }
});
