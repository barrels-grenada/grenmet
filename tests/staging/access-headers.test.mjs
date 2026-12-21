import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { accessHeadersFor, accessRouteHandler } from "./access-headers.ts";

const GMSDASH_ACCESS = /ACCESS_USE|gmsdashAccess/u;
const EVENTS_OPT_IN = /eventsAccess/u;
const TRACE_OFF = /^\s*trace: "off",$/mu;
const TRACE_ON =
  /trace: "(?:on|on-first-retry|retain-on-failure|on-all-retries)"/u;
const CONFIG_CREDENTIALS = /cloudflareAccess: cloudflareAccess\(\)/u;
// Anything that can put request headers on the browser, anywhere in the suite.
const BROWSER_HEADER_INJECTION =
  /setExtraHTTPHeaders|extraHTTPHeaders|route\.continue|route\.fulfill|\.continue\(|\.fulfill\(|\.fallback\(\s*\{/u;
// The token header names, whole or split ("CF-Access" + "-Client", cf.access.client).
const TOKEN_HEADER_NAME =
  /cf[\s"'`+.${}-]{0,8}access[\s"'`+.${}-]{0,8}client/iu;
// The credentials option and env names: only the files that own them may read them.
const CREDENTIAL_NAMES = /\bcloudflareAccess\b|CF_ACCESS_CLIENT/u;
// Exact paths relative to tests/staging, so a same-named file elsewhere is not an owner.
const CREDENTIAL_OWNERS = new Set([
  // Opens its own context for the after-timeout cancel and installs the Access route (installStagingAccess).
  "./cap-warning-cycle.signed-in.spec.ts",
  "./playwright.config.ts",
  "./printix-rehearsal.spec.ts",
  "./staging.ts",
]);
const NO_REDIRECT = /maxRedirects: 0/u;
const HEADER_ROUTE =
  /continue\(\s*\{|fallback\(\s*\{|setExtraHTTPHeaders|extraHTTPHeaders/u;
const FOLLOWS_REDIRECT = /maxRedirects: [1-9]/u;
const ROUTE_INSTALL = /context\.route\("\*\*\/\*", accessRouteHandler\(/u;
const TOKEN_HEADER_OWNER = "./access-headers.ts";
const SOURCE_FILE = /\.(?:ts|tsx|mts|js|mjs)$/u;
const TEST_FILE = /\.test\.mjs$/u;

/** Every source file under tests/staging and tests/kit, as [relative path, text]. */
function suiteSources() {
  const files = [];
  for (const dir of ["./", "../kit/"]) {
    const root = new URL(dir, import.meta.url);
    for (const name of readdirSync(root, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (SOURCE_FILE.test(name) && !TEST_FILE.test(name)) {
        files.push([
          `${dir}${name}`,
          readFileSync(new URL(name, root), "utf8"),
        ]);
      }
    }
  }
  return files;
}
const DOMAIN = "staging.example.test";
const CREDENTIALS = {
  clientId: "access-test-client-id-01",
  clientSecret: "access-test-client-secret-01",
};
const EXPECTED = {
  "CF-Access-Client-Id": CREDENTIALS.clientId,
  "CF-Access-Client-Secret": CREDENTIALS.clientSecret,
};
const EVENTS_URL = `https://events.${DOMAIN}/tickets?x=1`;

test("the Events origin gets both headers", () => {
  assert.deepEqual(accessHeadersFor(EVENTS_URL, DOMAIN, CREDENTIALS), EXPECTED);
});

test("every https host under the staging domain gets both headers", () => {
  for (const url of [
    `https://api.${DOMAIN}/api/v1/health`,
    `https://auth.${DOMAIN}/`,
    `https://gmspro.${DOMAIN}/meteogram`,
    `https://a.b.${DOMAIN}/`,
    `https://${DOMAIN}/`,
  ]) {
    assert.deepEqual(accessHeadersFor(url, DOMAIN, CREDENTIALS), EXPECTED, url);
  }
});

test("production, look-alike, http and other-port hosts get none", () => {
  for (const url of [
    "https://barrels.gd/",
    "https://api.barrels.gd/api/v1/health",
    "https://events.barrels.gd/",
    `https://events.${DOMAIN}.evil.example.test/`,
    `https://evil-${DOMAIN}/`,
    `https://evil${DOMAIN}/`,
    `https://${DOMAIN}.example/`,
    `https://${DOMAIN}@evil.example.test/`,
    `https://user:pw@events.${DOMAIN}/`,
    `http://events.${DOMAIN}/`,
    `https://events.${DOMAIN}:8443/`,
    "not a url",
  ]) {
    assert.equal(accessHeadersFor(url, DOMAIN, CREDENTIALS), null, url);
  }
});

test("nothing is sent when either credential is unset or empty", () => {
  const url = `https://events.${DOMAIN}/`;
  assert.equal(accessHeadersFor(url, DOMAIN, undefined), null);
  assert.equal(
    accessHeadersFor(url, DOMAIN, {
      clientId: "",
      clientSecret: CREDENTIALS.clientSecret,
    }),
    null
  );
  assert.equal(
    accessHeadersFor(url, DOMAIN, {
      clientId: CREDENTIALS.clientId,
      clientSecret: "",
    }),
    null
  );
});

/** A fake Playwright route that records what the handler does with it. */
function fakeRoute(url, requestHeaders = {}, fetchResult = "fetched") {
  const calls = { fetch: [], fulfill: [], continue: [], abort: [] };
  return {
    calls,
    request: () => ({ url: () => url, headers: () => requestHeaders }),
    fetch: (options) => {
      calls.fetch.push(options);
      return typeof fetchResult === "function"
        ? fetchResult()
        : Promise.resolve(fetchResult);
    },
    fulfill: (options) => {
      calls.fulfill.push(options);
      return Promise.resolve();
    },
    continue: (...args) => {
      calls.continue.push(args);
      return Promise.resolve();
    },
    abort: (...args) => {
      calls.abort.push(args);
      return Promise.resolve();
    },
  };
}

const handler = accessRouteHandler(DOMAIN, CREDENTIALS);

test("a staging host is fetched by Node with the token, no redirect followed, and fulfilled from that response", async () => {
  const route = fakeRoute(`https://auth.${DOMAIN}/signin?x=1`, {
    accept: "text/html",
    cookie: "keep=1",
  });
  await handler(route);
  assert.equal(route.calls.fetch.length, 1);
  const [options] = route.calls.fetch;
  assert.equal(options.maxRedirects, 0);
  assert.deepEqual(options.headers, {
    accept: "text/html",
    cookie: "keep=1",
    ...EXPECTED,
  });
  assert.deepEqual(route.calls.fulfill, [{ response: "fetched" }]);
  assert.equal(route.calls.continue.length, 0);
});

test("a token-named header from the page is replaced, never duplicated", async () => {
  const route = fakeRoute(`https://auth.${DOMAIN}/`, {
    "cf-access-client-id": "page-supplied",
    "CF-Access-Client-Secret": "page-supplied",
  });
  await handler(route);
  assert.deepEqual(route.calls.fetch[0].headers, EXPECTED);
});

test("every other request continues untouched: no fetch, no headers, no options", async () => {
  for (const url of [
    "https://barrels.gd/",
    "https://api.barrels.gd/api/v1/health",
    "https://www.example.org/",
    `https://events.${DOMAIN}.evil.example.test/`,
    `https://evil${DOMAIN}/`,
    `http://events.${DOMAIN}/`,
    `https://events.${DOMAIN}:8443/`,
    `https://user:pw@events.${DOMAIN}/`,
    "data:text/plain,hello",
    "not a url",
  ]) {
    const route = fakeRoute(url, { cookie: "a=1" });
    await handler(route);
    assert.equal(route.calls.fetch.length, 0, url);
    assert.equal(route.calls.fulfill.length, 0, url);
    assert.deepEqual(route.calls.continue, [[]], url);
  }
});

test("without credentials every request, staging included, continues untouched", async () => {
  for (const credentials of [undefined, { clientId: "", clientSecret: "" }]) {
    const route = fakeRoute(`https://auth.${DOMAIN}/`);
    await accessRouteHandler(DOMAIN, credentials)(route);
    assert.equal(route.calls.fetch.length, 0);
    assert.deepEqual(route.calls.continue, [[]]);
  }
});

test("a redirect from staging to production is followed by the browser, and the next hop gets no token", async () => {
  // Hop 1: Node fetches the staging host and the 3xx is handed to the browser.
  const hop1 = fakeRoute(`https://hr.${DOMAIN}/`, {}, { status: 302 });
  await handler(hop1);
  assert.equal(hop1.calls.fetch[0].maxRedirects, 0);
  assert.deepEqual(hop1.calls.fulfill, [{ response: { status: 302 } }]);
  // Hop 2: the browser requests the Location, which is production.
  const hop2 = fakeRoute("https://hr.barrels.gd/", {});
  await handler(hop2);
  assert.equal(hop2.calls.fetch.length, 0);
  assert.deepEqual(hop2.calls.continue, [[]]);
});

test("a failed fetch aborts the request and leaks nothing, not even the cause", async () => {
  const secret = CREDENTIALS.clientSecret;
  const route = fakeRoute(`https://auth.${DOMAIN}/`, {}, () =>
    Promise.reject(new Error(`sent CF-Access-Client-Secret: ${secret}`))
  );
  await handler(route);
  assert.deepEqual(route.calls.abort, [["failed"]]);
  assert.equal(route.calls.fulfill.length, 0);
  assert.equal(route.calls.continue.length, 0);
  // abort itself failing (page already closed) is swallowed too.
  const closed = fakeRoute(`https://auth.${DOMAIN}/`, {}, () =>
    Promise.reject(new Error(secret))
  );
  closed.abort = () => Promise.reject(new Error(secret));
  await handler(closed);
});

test("the token owner follows no redirect itself and builds the route once", () => {
  const owner = suiteSources().find(([name]) => name === TOKEN_HEADER_OWNER)[1];
  assert.match(owner, NO_REDIRECT);
  // Code only (comments explain the ban): no request-header route continue.
  const code = owner
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("*"))
    .join("\n");
  assert.doesNotMatch(code, HEADER_ROUTE);
  assert.doesNotMatch(owner, FOLLOWS_REDIRECT);
  // The handler is installed only through staging.ts, on the context.
  const staging = readFileSync(
    new URL("./staging.ts", import.meta.url),
    "utf8"
  );
  assert.match(staging, ROUTE_INSTALL);
});

test("the browser never carries the token: no header injection outside the owner's route handler", () => {
  // A browser request header survives every redirect, and hr, ops and the bare
  // staging domain redirect to production (#4573 review). The owner's handler
  // fulfils from a Node fetch, so no request the browser makes holds the token.
  const sources = suiteSources();
  assert.ok(sources.length > 20, "the scan found the suite");
  for (const [name, source] of sources) {
    // The owner's route handler is the one place that fulfils and continues.
    if (name === TOKEN_HEADER_OWNER) continue;
    assert.doesNotMatch(source, BROWSER_HEADER_INJECTION, name);
  }
});

test("the token header names appear only in access-headers.ts, even split or aliased", () => {
  for (const [name, source] of suiteSources()) {
    if (name === TOKEN_HEADER_OWNER) continue;
    assert.doesNotMatch(source, TOKEN_HEADER_NAME, name);
  }
});

test("only the files that own the credentials read the token option or its env names", () => {
  const readers = suiteSources()
    .filter(([, source]) => CREDENTIAL_NAMES.test(source))
    .map(([name]) => name)
    .sort();
  for (const name of readers) {
    assert.ok(CREDENTIAL_OWNERS.has(name), `${name} reads the Access token`);
  }
  assert.ok(readers.includes("./staging.ts"));
});

test("the scan patterns catch the injection attempts they are for", () => {
  for (const code of [
    "await context.setExtraHTTPHeaders({ a: b })",
    "use: { extraHTTPHeaders: h }",
    "await route.continue({ headers })",
    "route.fulfill({ status: 200 })",
  ]) {
    assert.match(code, BROWSER_HEADER_INJECTION, code);
  }
  for (const code of [
    'const h = "CF-Access-" + "Client-Id"',
    "const name = ['cf', 'access', 'client'].join('.') // cf.access.client",
    "headers['CF' + '-Access-Client-Id']",
  ]) {
    assert.match(code, TOKEN_HEADER_NAME, code);
  }
});

test("no spec opts in to the token: the config sends it to every journey and records no trace", () => {
  const specs = readdirSync(new URL("./", import.meta.url)).filter((name) =>
    name.endsWith(".spec.ts")
  );
  for (const name of specs) {
    const source = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, GMSDASH_ACCESS, name);
    assert.doesNotMatch(source, EVENTS_OPT_IN, name);
  }
  const config = readFileSync(
    new URL("./playwright.config.ts", import.meta.url),
    "utf8"
  );
  assert.match(config, TRACE_OFF);
  assert.doesNotMatch(config, TRACE_ON);
  assert.match(config, CONFIG_CREDENTIALS);
});
