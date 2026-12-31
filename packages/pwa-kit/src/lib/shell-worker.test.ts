import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const ORIGIN = "https://app.example";
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const WORKER = read("../../scripts/shell-worker.js");
const HTML =
  '<link href="/_next/static/a.css"><script src="/_next/static/a.js"></script>';

type Page = ReturnType<typeof page>;
type Item = string | { readonly url: string };
type Handler = (event: object) => void;

/** The worker in a phone whose network is `network(path)`, or none when it throws. */
function phone(
  network: (path: string) => Page,
  afterPageStored?: (response: Page) => Promise<void> | undefined
) {
  const stores = new Map<string, Map<string, Page>>([["bus-shell", new Map()]]);
  const handlers = new Map<string, Handler>();
  const pathOf = (item: Item) =>
    new URL(typeof item === "string" ? item : item.url, ORIGIN).pathname;
  const asked: string[] = [];
  const fetch = (item: Item) => {
    asked.push(typeof item === "string" ? item : item.url);
    // A network that throws is a refused promise, as in a browser.
    return new Promise<Page>((resolve) => resolve(network(pathOf(item))));
  };
  const cacheOf = (name: string) => {
    const store = stores.get(name) ?? new Map<string, Page>();
    stores.set(name, store);
    return {
      add: async (path: string) => {
        store.set(path, await fetch(path));
      },
      async addAll(paths: string[]) {
        for (const path of paths) {
          store.set(path, await fetch(path));
        }
      },
      delete: (item: Item) => store.delete(pathOf(item)),
      keys: () => [...store.keys()].map((path) => ({ url: ORIGIN + path })),
      match: (item: Item) => store.get(pathOf(item)),
      async put(item: Item, response: Page) {
        const path = pathOf(item);
        store.set(path, response);
        if (path === "/") {
          await afterPageStored?.(response);
        }
      },
    };
  };
  const caches = {
    delete: (name: string) => stores.delete(name),
    keys: () => Promise.resolve([...stores.keys()]),
    match: (item: Item) => {
      const store = [...stores.values()].find((one) => one.has(pathOf(item)));
      return Promise.resolve(store?.get(pathOf(item)));
    },
    open: (name: string) => Promise.resolve(cacheOf(name)),
  };
  const self = {
    addEventListener: (type: string, handler: Handler) =>
      handlers.set(type, handler),
    clients: { claim: () => undefined },
    location: { origin: ORIGIN },
    skipWaiting: () => undefined,
  };
  runInNewContext(WORKER, { Response, URL, caches, fetch, self, setTimeout });
  const run = async (type: string) => {
    let work: Promise<unknown> | undefined;
    handlers.get(type)?.({
      waitUntil: (promise: Promise<unknown>) => {
        work = promise;
      },
    });
    await work;
  };
  return {
    asked,
    stores,
    async open(url: string, options: object = {}) {
      let answer: Promise<Page> | undefined;
      const waiting: Promise<unknown>[] = [];
      handlers.get("fetch")?.({
        request: { method: "GET", mode: "navigate", url, ...options },
        respondWith: (promise: Promise<Page>) => {
          answer = promise;
        },
        waitUntil: (promise: Promise<unknown>) => waiting.push(promise),
      });
      const response = await answer;
      await Promise.all(waiting);
      return response;
    },
    async start() {
      await run("install");
      await run("activate");
    },
  };
}

function page(body = HTML, extra = {}) {
  return {
    body,
    clone() {
      return this;
    },
    ok: true,
    redirected: false,
    text: () => Promise.resolve(body),
    type: "basic",
    url: `${ORIGIN}/`,
    ...extra,
  };
}

function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

test("every app has the shared worker unchanged", () => {
  const cwd = fileURLToPath(new URL("../../../../apps/pwa", import.meta.url));
  const copies = globSync("*/public/sw.js", { cwd });
  expect(copies).toContain("salesbus/public/sw.js");
  for (const path of copies) {
    expect(read(`../../../../apps/pwa/${path}`), path).toBe(WORKER);
  }
});

test("opens the kept page without internet, also on the way back from sign-in", async () => {
  let online = true;
  const kept = page();
  const app = phone(() => {
    if (!online) {
      throw new TypeError("Failed to fetch");
    }
    return kept;
  });
  await app.start();
  expect([...app.stores.keys()]).toEqual(["pwa-shell-v3"]);
  online = false;
  expect(await app.open(`${ORIGIN}/`)).toBe(kept);
  expect(await app.open(`${ORIGIN}/?code=one&state=two`)).toBe(kept);
  const names = [...(app.stores.get("pwa-shell-v3")?.keys() ?? [])].join(" ");
  expect(names.includes("/_next/static/a.js")).toBe(true);
  expect(names.includes("code")).toBe(false);
});

test("keeps the shell without the return address", async () => {
  let current = page();
  const app = phone(() => current);
  app.stores.set("pwa-shell-v2", new Map([["/", current]]));
  await app.start();
  const callback = `${ORIGIN}/?code=one&state=two`;
  current = page(HTML, { url: callback });
  expect(await app.open(callback)).toBe(current);
  const kept = [...app.stores.values()]
    .find((cache) => cache.has("/"))
    ?.get("/");
  expect(kept?.url ?? "").not.toContain("?");
  expect(await kept?.text()).toBe(HTML);
  expect(app.stores.has("pwa-shell-v2")).toBe(false);
});

test("works in an app without a font of its own", async () => {
  const kept = page();
  const app = phone((path) => {
    if (path.startsWith("/fonts/")) {
      throw new TypeError("Request failed");
    }
    return kept;
  });
  await app.start();
  expect(app.stores.get("pwa-shell-v3")?.get("/")).toBe(kept);
});

test("shows the new page when there is internet", async () => {
  let current = page();
  const app = phone(() => current);
  await app.start();
  current = page('<script src="/_next/static/b.js"></script>');
  expect(await app.open(`${ORIGIN}/`)).toBe(current);
  const files = [...(app.stores.get("pwa-shell-v3")?.keys() ?? [])];
  expect(files.includes("/_next/static/b.js")).toBe(true);
  expect(files.includes("/_next/static/a.js")).toBe(true);
});

test("opens the latest page and script offline after overlapping updates", async () => {
  const older = page('<script src="/_next/static/older.js"></script>');
  const newer = page('<script src="/_next/static/newer.js"></script>');
  const script = page("newer script");
  const stored = gate();
  const resume = gate();
  let current = page();
  let online = true;
  const app = phone(
    (path) => {
      if (!online) {
        throw new TypeError("Failed to fetch");
      }
      return path === "/_next/static/newer.js" ? script : current;
    },
    (response) => {
      if (response !== older) {
        return Promise.resolve();
      }
      stored.open();
      return resume.opened;
    }
  );
  await app.start();
  current = older;
  const first = app.open(`${ORIGIN}/`);
  await stored.opened;
  current = newer;
  expect(await app.open(`${ORIGIN}/`)).toBe(newer);
  resume.open();
  await first;

  online = false;
  expect(await app.open(`${ORIGIN}/`)).toBe(newer);
  await expect(
    app.open(`${ORIGIN}/_next/static/newer.js`, { mode: "cors" })
  ).resolves.toBe(script);
});

test("never keeps an error page or a sign-in gate", async () => {
  const good = page();
  let answer = good;
  const app = phone(() => answer);
  await app.start();
  for (const extra of [
    { ok: false },
    { redirected: true },
    { type: "opaque" },
  ]) {
    answer = page("<p>not the app</p>", extra);
    await app.open(`${ORIGIN}/`);
    expect(app.stores.get("pwa-shell-v3")?.get("/")).toBe(good);
  }
});

test("leaves the API and every write alone", async () => {
  const app = phone(() => page());
  await app.start();
  const before = app.asked.length;
  await app.open("https://api.example/api/v1/orders", { mode: "cors" });
  await app.open(`${ORIGIN}/`, { method: "POST" });
  await app.open(`${ORIGIN}/data.json`, { mode: "cors" });
  expect(app.asked.length).toBe(before);
});
