import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  accessHeadersFor,
  offDomainRedirect,
  withAccessHeaders,
} from "./access-headers.ts";

const GMSDASH_ACCESS = /ACCESS_USE|gmsdashAccess/u;
const EVENTS_OPT_IN = /eventsAccess/u;
const TRACE_OFF = /^\s*trace: "off",$/mu;
const TRACE_ON =
  /trace: "(?:on|on-first-retry|retain-on-failure|on-all-retries)"/u;
const CONFIG_CREDENTIALS = /cloudflareAccess: cloudflareAccess\(\)/u;
const ROUTE_CONTINUE = /route\.continue\(\{ headers \}\)/u;
const PROXY_FULFILL = /route\.fulfill|routeAccessRequest/u;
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

test("the browser's own request keeps its headers and gains the token (#4566)", () => {
  const headers = withAccessHeaders(
    EVENTS_URL,
    { accept: "text/html", "user-agent": "journey-browser" },
    DOMAIN,
    CREDENTIALS
  );
  assert.deepEqual(headers, {
    accept: "text/html",
    "user-agent": "journey-browser",
    ...EXPECTED,
  });
});

test("a token header the request already has is replaced, whatever its case", () => {
  const headers = withAccessHeaders(
    EVENTS_URL,
    { "cf-access-client-id": "stale-id", "CF-ACCESS-CLIENT-SECRET": "stale" },
    DOMAIN,
    CREDENTIALS
  );
  assert.deepEqual(headers, EXPECTED);
});

test("an off-domain request, or no credentials, gets no headers to continue with", () => {
  for (const url of [
    "https://staging.barrels.gd.evil.example.test/",
    `http://events.${DOMAIN}/`,
    "https://cdn.example.test/app.js",
  ]) {
    assert.equal(withAccessHeaders(url, {}, DOMAIN, CREDENTIALS), null, url);
  }
  assert.equal(withAccessHeaders(EVENTS_URL, {}, DOMAIN, undefined), null);
});

test("the hops of an app to sign-in redirect all stay on the staging domain", () => {
  const app = `https://admin.${DOMAIN}/signin?returnTo=%2F`;
  const auth = `https://auth.${DOMAIN}/continue?app=barrels-admin`;
  assert.equal(offDomainRedirect(app, auth, DOMAIN), false);
});

test("a redirect that leaves the staging domain is flagged, an off-domain start is not", () => {
  const away = "https://accounts.example.test/login";
  assert.equal(
    offDomainRedirect(`https://auth.${DOMAIN}/`, away, DOMAIN),
    true
  );
  assert.equal(
    offDomainRedirect(away, `https://auth.${DOMAIN}/`, DOMAIN),
    false
  );
  assert.equal(
    offDomainRedirect(away, "https://other.example.test/", DOMAIN),
    false
  );
});

test("staging requests are continued by the browser, never fulfilled from a proxy", () => {
  // A fulfilled 3xx is followed by the browser without being routed again, so
  // the redirect hop lost the token and Access answered with its login page.
  const source = readFileSync(new URL("./staging.ts", import.meta.url), "utf8");
  assert.match(source, ROUTE_CONTINUE);
  assert.doesNotMatch(source, PROXY_FULFILL);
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
