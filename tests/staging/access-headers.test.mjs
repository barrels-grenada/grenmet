import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  accessHeadersFor,
  acquireAccessCookie,
  parseHostCookie,
} from "./access-headers.ts";

const GMSDASH_ACCESS = /ACCESS_USE|gmsdashAccess/u;
const EVENTS_OPT_IN = /eventsAccess/u;
const TRACE_OFF = /^\s*trace: "off",$/mu;
const TRACE_ON =
  /trace: "(?:on|on-first-retry|retain-on-failure|on-all-retries)"/u;
const CONFIG_CREDENTIALS = /cloudflareAccess: cloudflareAccess\(\)/u;
const BROWSER_HEADER_INJECTION =
  /route\.continue|route\.fulfill|setExtraHTTPHeaders|extraHTTPHeaders|CF-Access-Client|accessHeadersFor\(request/u;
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

const HOST = `auth.${DOMAIN}`;
const COOKIE_HEADER = `CF_Authorization=jwt-test-value-01; Path=/; Domain=.${DOMAIN}; Secure; HttpOnly; SameSite=Lax; Max-Age=3600`;

function answer(setCookies, status = 302) {
  const headers = new Headers();
  for (const value of setCookies) headers.append("set-cookie", value);
  return new Response(null, { status, headers });
}

test("the Access cookie is host-only, never the Domain attribute, whatever the header says", () => {
  const cookie = parseHostCookie(COOKIE_HEADER, HOST, Date.UTC(2026, 11, 21));
  assert.deepEqual(cookie, {
    name: "CF_Authorization",
    value: "jwt-test-value-01",
    domain: HOST,
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    expires: Date.UTC(2026, 11, 21) / 1000 + 3600,
  });
  assert.equal(parseHostCookie("=novalue", HOST), null);
  assert.equal(parseHostCookie("junk", HOST), null);
});

test("the cookie is acquired by Node with the token and no redirect followed", async () => {
  const calls = [];
  const cookie = await acquireAccessCookie(
    HOST,
    DOMAIN,
    CREDENTIALS,
    (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(answer(["other=1", COOKIE_HEADER]));
    }
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://${HOST}/`);
  assert.equal(calls[0].init.redirect, "manual");
  assert.deepEqual(calls[0].init.headers, EXPECTED);
  assert.equal(cookie.name, "CF_Authorization");
  assert.equal(cookie.domain, HOST);
  assert.equal(cookie.secure, true);
});

test("no cookie back (strict mode, or a host that does not answer) gives null and keeps no secret", async () => {
  const secret = CREDENTIALS.clientSecret;
  assert.equal(
    await acquireAccessCookie(HOST, DOMAIN, CREDENTIALS, () =>
      Promise.resolve(answer(["session=1; Path=/"]))
    ),
    null
  );
  assert.equal(
    await acquireAccessCookie(HOST, DOMAIN, CREDENTIALS, () =>
      Promise.reject(new Error(`sent CF-Access-Client-Secret: ${secret}`))
    ),
    null
  );
});

test("hosts off the staging domain, and missing credentials, make no request at all", async () => {
  let calls = 0;
  const stub = () => {
    calls += 1;
    return Promise.resolve(answer([COOKIE_HEADER]));
  };
  for (const host of ["barrels.gd", `auth.${DOMAIN}.evil.example.test`]) {
    assert.equal(
      await acquireAccessCookie(host, DOMAIN, CREDENTIALS, stub),
      null
    );
  }
  assert.equal(await acquireAccessCookie(HOST, DOMAIN, undefined, stub), null);
  assert.equal(calls, 0);
});

test("the browser never carries the token: no header injection, route proxy or fulfill exists", () => {
  // A browser request header survives every redirect, and hr, ops and the bare
  // staging domain redirect to production (#4573 review).
  for (const name of [
    "staging.ts",
    "playwright.config.ts",
    "printix-rehearsal.spec.ts",
  ]) {
    const source = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, BROWSER_HEADER_INJECTION, name);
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
