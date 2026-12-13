import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  accessHeadersFor,
  EVENTS_ACCESS_USE,
  GMSDASH_ACCESS_USE,
  parseSetCookie,
  routeAccessRequest as routeEventsRequest,
} from "./access-headers.ts";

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

/** A fetch stub that records each call and answers with `reply(url, init)`. */
function fetchStub(reply) {
  const calls = [];
  const fetchImpl = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(reply(url, init));
  };
  return { calls, fetchImpl };
}

const ok = () =>
  new Response("<h1>Events</h1>", {
    status: 200,
    headers: {
      "content-type": "text/html",
      "set-cookie": "session=abc; Path=/",
      "content-encoding": "gzip",
    },
  });

const routed = (url, extra = {}) => ({
  url,
  method: "GET",
  headers: { accept: "text/html", host: `events.${DOMAIN}`, ...extra },
  body: null,
});

test("the Events origin gets both headers", () => {
  assert.deepEqual(accessHeadersFor(EVENTS_URL, DOMAIN, CREDENTIALS), EXPECTED);
});

test("other hosts, including the API and look-alike hosts, get none", () => {
  for (const url of [
    `https://api.${DOMAIN}/api/v1/health`,
    `https://auth.${DOMAIN}/`,
    `https://events.${DOMAIN}.evil.example.test/`,
    `https://evil-events.${DOMAIN}/`,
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

test("the Events journey records no trace, screenshot or video", () => {
  assert.equal(EVENTS_ACCESS_USE.eventsAccess, true);
  assert.equal(EVENTS_ACCESS_USE.trace, "off");
  assert.equal(EVENTS_ACCESS_USE.screenshot, "off");
  assert.equal(EVENTS_ACCESS_USE.video, "off");
});

test("the Events origin is fetched with Node, with the headers, never following a redirect", async () => {
  const stub = fetchStub(ok);
  const decision = await routeEventsRequest(routed(EVENTS_URL), {
    domain: DOMAIN,
    credentials: CREDENTIALS,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(stub.calls.length, 1);
  const { url, init } = stub.calls[0];
  assert.equal(url, EVENTS_URL);
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal, "a timeout signal is set");
  assert.equal(init.headers["CF-Access-Client-Id"], CREDENTIALS.clientId);
  assert.equal(
    init.headers["CF-Access-Client-Secret"],
    CREDENTIALS.clientSecret
  );
  assert.equal(init.headers.accept, "text/html");
  assert.equal(
    init.headers.host,
    undefined,
    "the client's host header is dropped"
  );
  assert.equal(decision.kind, "fulfill");
  assert.equal(decision.status, 200);
  assert.equal(decision.headers["content-type"], "text/html");
  assert.equal(
    decision.headers["set-cookie"],
    undefined,
    "set-cookie is not copied"
  );
  assert.equal(decision.headers["content-encoding"], undefined);
  assert.equal(new TextDecoder().decode(decision.body), "<h1>Events</h1>");
});

test("the staging basic-auth gate behind Access is answered too (#3718 follow-up)", async () => {
  // Traefik checks basic auth on every staging web host; the browser answers only
  // a challenge, which a routed request never sees, so the proxy adds it.
  const basicAuth = { username: "journey-user", password: "journey-pass" };
  const expected = `Basic ${Buffer.from("journey-user:journey-pass").toString("base64")}`;
  const stub = fetchStub(ok);
  await routeEventsRequest(routed(EVENTS_URL), {
    domain: DOMAIN,
    credentials: CREDENTIALS,
    basicAuth,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(stub.calls[0].init.headers.Authorization, expected);

  const own = fetchStub(ok);
  await routeEventsRequest(
    routed(EVENTS_URL, { authorization: "Basic browser-own" }),
    {
      domain: DOMAIN,
      credentials: CREDENTIALS,
      basicAuth,
      fetchImpl: own.fetchImpl,
    }
  );
  assert.equal(own.calls[0].init.headers.authorization, "Basic browser-own");
  assert.equal(own.calls[0].init.headers.Authorization, undefined);

  const none = fetchStub(ok);
  await routeEventsRequest(routed(EVENTS_URL), {
    domain: DOMAIN,
    credentials: CREDENTIALS,
    fetchImpl: none.fetchImpl,
  });
  assert.equal(none.calls[0].init.headers.Authorization, undefined);
});

test("other origins and missing credentials fall back, and nothing is fetched", async () => {
  const urls = [
    `https://api.${DOMAIN}/api/v1/health`,
    `https://events.${DOMAIN}.evil.example.test/`,
  ];
  for (const url of urls) {
    const stub = fetchStub(ok);
    const decision = await routeEventsRequest(routed(url), {
      domain: DOMAIN,
      credentials: CREDENTIALS,
      fetchImpl: stub.fetchImpl,
    });
    assert.deepEqual(decision, { kind: "fallback" }, url);
    assert.equal(stub.calls.length, 0, url);
  }
  const stub = fetchStub(ok);
  const unset = await routeEventsRequest(routed(EVENTS_URL), {
    domain: DOMAIN,
    credentials: undefined,
    fetchImpl: stub.fetchImpl,
  });
  assert.deepEqual(unset, { kind: "fallback" });
  assert.equal(stub.calls.length, 0);
});

test("an Access redirect goes back to the browser as it is, once", async () => {
  const login = "https://access.example.test/cdn-cgi/access/login";
  const stub = fetchStub(
    () => new Response(null, { status: 302, headers: { location: login } })
  );
  const decision = await routeEventsRequest(routed(EVENTS_URL), {
    domain: DOMAIN,
    credentials: CREDENTIALS,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(stub.calls.length, 1, "the redirect is not followed");
  assert.equal(decision.kind, "fulfill");
  assert.equal(decision.status, 302);
  assert.equal(decision.headers.location, login);
});

test("a failed fetch aborts, and the token never reaches the result", async () => {
  const secret = CREDENTIALS.clientSecret;
  const leaky = new Error(
    `connect failed, sent CF-Access-Client-Secret: ${secret}`
  );
  leaky.cause = new Error(`cause echoes ${secret}`);
  for (const thrown of [leaky, `string echoes ${secret}`]) {
    const decision = await routeEventsRequest(routed(EVENTS_URL), {
      domain: DOMAIN,
      credentials: CREDENTIALS,
      fetchImpl: () => Promise.reject(thrown),
    });
    assert.deepEqual(decision, { kind: "abort" });
    assert.equal(JSON.stringify(decision).includes(secret), false);
    assert.equal(
      JSON.stringify(decision).includes(CREDENTIALS.clientId),
      false
    );
  }
});

test("a timeout or unreadable body aborts too", async () => {
  const decision = await routeEventsRequest(routed(EVENTS_URL), {
    domain: DOMAIN,
    credentials: CREDENTIALS,
    fetchImpl: async () => ({
      status: 200,
      headers: new Headers(),
      arrayBuffer: () => Promise.reject(new Error("socket closed")),
    }),
  });
  assert.deepEqual(decision, { kind: "abort" });
});

test("the gmsdash origin gets the headers only when the journey names that app", () => {
  const url = `https://gmsdash.${DOMAIN}/meteogram`;
  assert.deepEqual(
    accessHeadersFor(url, DOMAIN, CREDENTIALS, "gmsdash"),
    EXPECTED
  );
  assert.equal(accessHeadersFor(url, DOMAIN, CREDENTIALS), null);
  assert.equal(
    accessHeadersFor(EVENTS_URL, DOMAIN, CREDENTIALS, "gmsdash"),
    null
  );
  for (const other of [
    `https://auth.${DOMAIN}/signin`,
    `https://api.${DOMAIN}/api/v1/health`,
    `https://gmsdash.${DOMAIN}.evil.example.test/`,
    `http://gmsdash.${DOMAIN}/`,
  ]) {
    assert.equal(
      accessHeadersFor(other, DOMAIN, CREDENTIALS, "gmsdash"),
      null,
      other
    );
  }
});

test("a gmsdash journey records nothing and its redirect to sign-in is not followed", async () => {
  assert.equal(GMSDASH_ACCESS_USE.gmsdashAccess, true);
  assert.equal(GMSDASH_ACCESS_USE.trace, "off");
  assert.equal(GMSDASH_ACCESS_USE.screenshot, "off");
  assert.equal(GMSDASH_ACCESS_USE.video, "off");
  const login = `https://auth.${DOMAIN}/signin?next=x`;
  const stub = fetchStub(
    () => new Response(null, { status: 307, headers: { location: login } })
  );
  const decision = await routeEventsRequest(
    routed(`https://gmsdash.${DOMAIN}/signin`),
    {
      app: "gmsdash",
      domain: DOMAIN,
      credentials: CREDENTIALS,
      keepCookies: true,
      fetchImpl: stub.fetchImpl,
    }
  );
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].init.redirect, "manual");
  assert.equal(
    stub.calls[0].init.headers["CF-Access-Client-Id"],
    CREDENTIALS.clientId
  );
  assert.equal(decision.status, 307);
  assert.equal(decision.headers.location, login);
});

test("set-cookie values are returned only when the route keeps cookies", async () => {
  const reply = () => {
    const headers = new Headers();
    headers.append("set-cookie", "a=1; Path=/; HttpOnly");
    headers.append("set-cookie", "b=2; Secure");
    return new Response("x", { status: 200, headers });
  };
  const url = `https://gmsdash.${DOMAIN}/auth/callback`;
  const kept = await routeEventsRequest(routed(url), {
    app: "gmsdash",
    domain: DOMAIN,
    credentials: CREDENTIALS,
    keepCookies: true,
    fetchImpl: () => Promise.resolve(reply()),
  });
  assert.deepEqual(kept.setCookies, ["a=1; Path=/; HttpOnly", "b=2; Secure"]);
  assert.equal(kept.headers["set-cookie"], undefined);
  const dropped = await routeEventsRequest(routed(url), {
    app: "gmsdash",
    domain: DOMAIN,
    credentials: CREDENTIALS,
    fetchImpl: () => Promise.resolve(reply()),
  });
  assert.deepEqual(dropped.setCookies, []);
});

test("parseSetCookie reads a session cookie, and a host-only one stays host-only", () => {
  const url = `https://gmsdash.${DOMAIN}/auth/callback?code=x`;
  assert.deepEqual(
    parseSetCookie("sid=abc=1; Path=/; HttpOnly; Secure; SameSite=Lax", url),
    {
      name: "sid",
      value: "abc=1",
      domain: `gmsdash.${DOMAIN}`,
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    }
  );
  assert.equal(parseSetCookie("=novalue", url), null);
  assert.equal(parseSetCookie("junk", url), null);
});

test("parseSetCookie reads Domain, Max-Age and Expires", () => {
  const url = `https://gmsdash.${DOMAIN}/`;
  const domain = parseSetCookie(`s=1; Domain=.${DOMAIN}; Path=/x`, url);
  assert.equal(domain.domain, `.${DOMAIN}`);
  assert.equal(domain.path, "/x");
  const now = Date.UTC(2026, 11, 13);
  assert.equal(
    parseSetCookie("s=1; Max-Age=60", url, now).expires,
    now / 1000 + 60
  );
  assert.equal(
    parseSetCookie("s=1; Expires=Mon, 14 Dec 2026 00:00:00 GMT", url, now)
      .expires,
    Date.UTC(2026, 11, 14) / 1000
  );
});

test("each Access spec opts in to its own app only, at file level before its describes", () => {
  const specs = readdirSync(new URL("./", import.meta.url)).filter((name) =>
    name.endsWith(".spec.ts")
  );
  const read = (name) =>
    readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
  const optingIn = (constant) =>
    specs.filter((name) => read(name).includes(constant));
  assert.deepEqual(optingIn("EVENTS_ACCESS_USE"), ["products.spec.ts"]);
  const gmsdashSpecs = specs.filter((name) => name.startsWith("gmsdash-"));
  assert.ok(gmsdashSpecs.length >= 4);
  assert.deepEqual(optingIn("GMSDASH_ACCESS_USE"), gmsdashSpecs);
  for (const [name, constant] of [
    ["products.spec.ts", "EVENTS_ACCESS_USE"],
    ...gmsdashSpecs.map((spec) => [spec, "GMSDASH_ACCESS_USE"]),
  ]) {
    const source = read(name);
    const use = source.indexOf(`test.use(${constant})`);
    assert.ok(use >= 0, `${name} sets the options`);
    assert.ok(
      use < source.indexOf("test.describe("),
      `${name}: set at file level, before the describes`
    );
  }
});
