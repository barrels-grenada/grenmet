import { createServer } from "node:http";

const functionalFailure = /Functional smoke failed/u;
const cmsFailure = /CMS sign-in destination failed/u;
const authFailure = /auth.staging.example.test/u;

import assert from "node:assert/strict";
import test from "node:test";
import {
  check,
  checkCmsSignIn,
  checkDeployment,
  excerpt,
  validPage,
  warmUp,
  withAccessToken,
  withEdgeCredentials,
} from "./smoke.mjs";

const NOT_READY_503 =
  /HTTP 503; expected "ready"; got "no available server"\)/u;

process.env.SMOKE_RETRY_DELAY_MS = "0";

test("deployment probes the real sign-in route and requires its form", async () => {
  const urls = [];
  const fetcher = (url) => {
    urls.push(url);
    const { hostname, pathname } = new URL(url);
    if (pathname === "/auth/start")
      return Promise.resolve(cmsHandoff("staging.example.test"));
    if (pathname === "/signin")
      return Promise.resolve(new Response(cmsLink("staging.example.test")));
    if (hostname.startsWith("auth.")) {
      return Promise.resolve(
        new Response("<form>Sign in</form>", {
          status: ["/", "/continue"].includes(pathname) ? 200 : 404,
        })
      );
    }
    return Promise.resolve(
      new Response(
        '<main>{"status":"ok","deskUpdates":{},"docs":[],"ready":true,"data":[],"products":[]}</main>'
      )
    );
  };
  await checkDeployment("staging.example.test", fetcher);
  assert.ok(urls.some((url) => url === "https://auth.staging.example.test/"));
  // The portal host is retried while its certificate is issued (first deploy).
  let portalCalls = 0;
  await checkDeployment("staging.example.test", (url) => {
    if (new URL(url).hostname.startsWith("gms.")) {
      portalCalls += 1;
      if (portalCalls <= 2) {
        return Promise.reject(new Error("TLS handshake not ready"));
      }
    }
    return fetcher(url);
  });
  assert.ok(portalCalls >= 3);
  await assert.rejects(
    checkDeployment("staging.example.test", (url) =>
      new URL(url).hostname.startsWith("auth.")
        ? Promise.resolve(new Response("<html>Empty shell</html>"))
        : fetcher(url)
    ),
    authFailure
  );
});

test("rejects streamed 200 render failures", () => {
  assert.equal(
    validPage({ ok: true }, "<main>Application error:</main>", "<main"),
    false
  );
  assert.equal(
    validPage({ ok: true }, '<main></main>{"digest":"12345"}', "<main"),
    false
  );
  assert.equal(validPage({ ok: true }, "<main>Ready</main>", "<main"), true);
});
test("requires meaningful content and rejects HTTP errors", () => {
  assert.equal(
    validPage({ ok: true }, "<html>proxy error</html>", "<main"),
    false
  );
  assert.equal(
    validPage({ ok: false }, "<main>Failure</main>", "<main"),
    false
  );
  assert.equal(
    validPage({ ok: true }, '{"docs":[],"totalDocs":0}', '"docs":'),
    true
  );
});
test("propagates network failures", async () => {
  await assert.rejects(
    check("https://cms.example.test", '"docs":', () =>
      Promise.reject(new Error("network unavailable"))
    )
  );
});

test("CAP and product storage failures block release rather than reading as empty feeds", async () => {
  for (const failedPath of ["/api/cap/latest-active", "/api/public/products"]) {
    await assert.rejects(
      checkDeployment("staging.example.test", (url) =>
        Promise.resolve(
          new Response(
            new URL(url).pathname === failedPath
              ? "Unavailable"
              : '<main><form>{"status":"ok","deskUpdates":{},"docs":[],"ready":true,"data":[],"products":[]}</form></main>',
            { status: new URL(url).pathname === failedPath ? 503 : 200 }
          )
        )
      )
    );
  }
});

test("deployment smoke no longer probes the retired Hono API", async () => {
  const urls = [];
  await checkDeployment("example.test", (url) => {
    urls.push(url);
    if (new URL(url).pathname === "/auth/start")
      return Promise.resolve(cmsHandoff("example.test"));
    if (new URL(url).pathname === "/signin")
      return Promise.resolve(new Response(cmsLink("example.test")));
    return Promise.resolve(
      new Response(
        '<main><form>{"deskUpdates":{},"docs":[],"ready":true,"data":[],"products":[]}</form></main>'
      )
    );
  });
  assert.ok(!urls.some((url) => new URL(url).hostname.startsWith("hapi.")));
  // The CMS check uses the homepage feed GMS reads, not a removed collection.
  assert.ok(
    urls.some((url) => url === "https://cms.example.test/api/public/home")
  );
  assert.ok(!urls.some((url) => new URL(url).pathname === "/api/content"));
});

function cmsLink() {
  return '<a href="/auth/start?returnTo=%2Fadmin">Sign in with GMS</a>';
}

function cmsHandoff(domain, overrides = {}) {
  return new Response(null, {
    status: 307,
    headers: {
      location: `https://auth.${domain}/continue?app=cms&state=${"a".repeat(32)}`,
    },
    ...overrides,
  });
}

function cmsFetcher(domain, body = cmsLink(), handoff = cmsHandoff(domain)) {
  return (url) => {
    const path = new URL(url).pathname;
    if (path === "/signin") return Promise.resolve(new Response(body));
    if (path === "/auth/start") return Promise.resolve(handoff);
    return Promise.resolve(new Response("<form>Sign in</form>"));
  };
}

test("CMS sign-in follows the local SSO start route to the matching auth environment", async () => {
  const domain = "staging.example.test";
  const requests = [];
  const fetcher = cmsFetcher(domain);
  await checkCmsSignIn(domain, (url, options) => {
    requests.push({ url, redirect: options.redirect });
    return fetcher(url, options);
  });
  assert.deepEqual(
    requests.map(({ redirect }) => redirect),
    ["follow", "manual", "follow"]
  );
  assert.equal(
    requests[1].url,
    `https://cms.${domain}/auth/start?returnTo=%2Fadmin`
  );
});

test("CMS sign-in rejects obsolete links, unsafe return paths and render failures", async () => {
  const domain = "staging.example.test";
  for (const body of [
    '<a href="http://localhost:3000/?app=gms-cms">Sign in</a>',
    '<a href="https://auth.staging.example.test/?app=gms-cms">Sign in</a>',
    '<a href="https://cms.example.test/auth/start?returnTo=%2Fadmin">Sign in</a>',
    '<a href="/auth/start?returnTo=https%3A%2F%2Fother.example.test">Sign in</a>',
    '<a href="/auth/start?returnTo=%2F">Sign in</a>',
    `<script>${cmsLink()}</script>Application error:`,
    "<main>Sign in</main>",
  ]) {
    await assert.rejects(
      checkCmsSignIn(domain, cmsFetcher(domain, body)),
      cmsFailure
    );
  }
  await assert.rejects(
    checkCmsSignIn(
      domain,
      async () => new Response(cmsLink(), { status: 500 })
    ),
    cmsFailure
  );
});

test("CMS handoff rejects wrong origin, app, path, missing state and non-redirects", async () => {
  const domain = "staging.example.test";
  const correct = cmsHandoff(domain).headers.get("location");
  for (const location of [
    correct.replace("staging.example.test", "example.test"),
    correct.replace("https:", "http:"),
    correct.replace("/continue?", "/?"),
    correct.replace("app=cms", "app=events"),
    correct.split("&state=")[0],
    "not-a-url",
  ]) {
    await assert.rejects(
      checkCmsSignIn(
        domain,
        cmsFetcher(
          domain,
          cmsLink(),
          cmsHandoff(domain, { headers: { location } })
        )
      ),
      cmsFailure
    );
  }
  for (const status of [200, 404, 500]) {
    await assert.rejects(
      checkCmsSignIn(
        domain,
        cmsFetcher(domain, cmsLink(), cmsHandoff(domain, { status }))
      ),
      cmsFailure
    );
  }
});

test("staging edge credentials reach web hosts of the domain only", async () => {
  const domain = "staging.barrels.gd";
  const seen = new Map();
  const fetcher = (url, init = {}) => {
    seen.set(url, new Headers(init.headers).get("authorization"));
    return Promise.resolve(new Response("ok"));
  };
  const wrapped = withEdgeCredentials(fetcher, domain, "probe:secret");
  await wrapped(`https://weather.${domain}/`, {
    redirect: "follow",
    headers: { accept: "text/html" },
  });
  await wrapped(`https://api.${domain}/api/v1/utils/ready/`);
  await wrapped("https://auth.example.org/");
  assert.equal(
    seen.get(`https://weather.${domain}/`),
    `Basic ${Buffer.from("probe:secret").toString("base64")}`
  );
  assert.equal(seen.get(`https://api.${domain}/api/v1/utils/ready/`), null);
  assert.equal(seen.get("https://auth.example.org/"), null);
  assert.equal(withEdgeCredentials(fetcher, domain, ""), fetcher);
  assert.equal(withEdgeCredentials(fetcher, domain, undefined), fetcher);
});

test("Access token headers go to every staging host and never leak", async () => {
  const domain = "staging.barrels.gd";
  const seen = new Map();
  const fetcher = (url, init = {}) => {
    const h = new Headers(init.headers);
    seen.set(url, [
      h.get("cf-access-client-id"),
      h.get("cf-access-client-secret"),
    ]);
    return Promise.resolve(new Response("ok"));
  };
  const wrapped = withAccessToken(fetcher, domain, "id-01", "secret-01");
  const inside = [
    `https://events.${domain}/`,
    `https://api.${domain}/api/v1/utils/ready/`,
    `https://weather.${domain}/`,
    `https://${domain}/`,
  ];
  const outside = [
    "https://api.example.test/",
    "https://events.example.test/",
    `https://events.${domain}.evil.test/`,
    `https://evil-${domain}/`,
    `http://events.${domain}/`,
    `https://events.${domain}:8443/`,
    "https://events.barrels.gd/",
  ];
  for (const url of [...inside, ...outside])
    await wrapped(url, { headers: { accept: "text/html" } });
  for (const url of inside)
    assert.deepEqual(seen.get(url), ["id-01", "secret-01"], url);
  for (const url of outside) assert.deepEqual(seen.get(url), [null, null], url);
  assert.equal(withAccessToken(fetcher, domain, "", "secret-01"), fetcher);
  assert.equal(withAccessToken(fetcher, domain, "id-01", undefined), fetcher);
  assert.equal(withAccessToken(fetcher, domain, undefined, undefined), fetcher);
});

test("a production or foreign domain gets no Access token, even with credentials set", () => {
  const fetcher = () => Promise.resolve(new Response("ok"));
  for (const domain of [
    "barrels.gd",
    "example.test",
    "staging.example.test",
    "evil-staging.barrels.gd",
    "staging.barrels.gd.evil.test",
    "",
  ])
    assert.equal(
      withAccessToken(fetcher, domain, "id-01", "secret-01"),
      fetcher,
      domain
    );
  assert.notEqual(
    withAccessToken(fetcher, "staging.barrels.gd", "id-01", "secret-01"),
    fetcher
  );
  assert.notEqual(
    withAccessToken(fetcher, "admin.staging.barrels.gd", "id-01", "secret-01"),
    fetcher
  );
});

test("Access token follows a redirect inside the staging domain only", async () => {
  const domain = "staging.barrels.gd";
  const seen = [];
  const fetcher = (url, init = {}) => {
    seen.push([url, new Headers(init.headers).get("cf-access-client-id")]);
    if (url === `https://a.${domain}/`)
      return Promise.resolve(Response.redirect(`https://b.${domain}/x`, 302));
    if (url === `https://b.${domain}/x`)
      return Promise.resolve(
        Response.redirect("https://login.example.org/", 302)
      );
    return Promise.resolve(new Response("ok"));
  };
  const wrapped = withAccessToken(fetcher, domain, "id-01", "secret-01");
  const res = await wrapped(`https://a.${domain}/`, { redirect: "follow" });
  assert.equal(res.status, 302);
  assert.deepEqual(seen, [
    [`https://a.${domain}/`, "id-01"],
    [`https://b.${domain}/x`, "id-01"],
  ]);
});

test("Access token requests never follow a redirect to another origin", async () => {
  const received = [];
  const target = createServer((req, res) => {
    received.push(req.headers);
    res.end("target");
  });
  await new Promise((r) => target.listen(0, "127.0.0.1", r));
  const { port } = target.address();
  const origin = createServer((_req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${port}/` });
    res.end();
  });
  await new Promise((r) => origin.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${origin.address().port}/`;
  try {
    // Stand in for events.<domain>: route that origin to the local server.
    const domain = "staging.barrels.gd";
    const routed = (u, init) =>
      fetch(u.replace(`https://events.${domain}/`, url), init);
    const wrapped = withAccessToken(routed, domain, "id-01", "secret-01");
    const res = await wrapped(`https://events.${domain}/`, {
      redirect: "follow",
    });
    assert.equal(res.status, 302);
    assert.equal(received.length, 0);
  } finally {
    origin.close();
    target.close();
  }
});

test("Access token secret is not logged", async () => {
  const logged = [];
  const spies = ["log", "error", "warn"].map((m) => {
    const orig = console[m];
    console[m] = (...a) => logged.push(a.join(" "));
    return () => {
      console[m] = orig;
    };
  });
  try {
    const wrapped = withAccessToken(
      () => Promise.resolve(new Response("ok")),
      "staging.barrels.gd",
      "id-01",
      "secret-01"
    );
    await wrapped("https://events.staging.barrels.gd/");
  } finally {
    for (const restore of spies) restore();
  }
  assert.ok(!logged.join("\n").includes("secret-01"));
});

test("CMS handoff requires a working auth sign-in form", async () => {
  const domain = "staging.example.test";
  const fetcher = cmsFetcher(domain);
  await assert.rejects(
    checkCmsSignIn(domain, (url, options) =>
      new URL(url).pathname === "/continue"
        ? Promise.resolve(new Response("<main>Unavailable</main>"))
        : fetcher(url, options)
    ),
    functionalFailure
  );
});

test("warm-up sends one unmeasured request per host and ignores its failures", async () => {
  const hosts = [];
  await warmUp("staging.example.test", (url, init) => {
    hosts.push(new URL(url).hostname);
    assert.ok(init.signal);
    return Promise.reject(new Error("cold start"));
  });
  assert.equal(new Set(hosts).size, 9);
  assert.equal(hosts.length, 9);
});

test("a single cold-start failure per check is retried, a second one is still loud", async () => {
  const ok = (url) => {
    const { hostname, pathname } = new URL(url);
    if (pathname === "/auth/start")
      return Promise.resolve(cmsHandoff("staging.example.test"));
    if (pathname === "/signin")
      return Promise.resolve(new Response(cmsLink("staging.example.test")));
    if (hostname.startsWith("auth."))
      return Promise.resolve(new Response("<form>Sign in</form>"));
    return Promise.resolve(
      new Response(
        '<main>{"deskUpdates":{},"ready":true,"data":[],"products":[]}</main>'
      )
    );
  };
  const failedOnce = new Set();
  await checkDeployment("staging.example.test", (url, init) => {
    const key = new URL(url).hostname + new URL(url).pathname;
    if (init?.signal && !failedOnce.has(key) && key.startsWith("docs.")) {
      failedOnce.add(key);
      return Promise.reject(new Error("slow"));
    }
    return ok(url);
  });
  await assert.rejects(
    checkDeployment("staging.example.test", (url) =>
      new URL(url).hostname.startsWith("docs.")
        ? Promise.resolve(new Response("<html>nope</html>"))
        : ok(url)
    ),
    functionalFailure
  );
});

test("a failed check says what came back, so a proxy 503 reads differently from the app's", async () => {
  await assert.rejects(
    check("https://api.example.test/api/v1/utils/ready/", '"ready"', () =>
      Promise.resolve(new Response("no available server", { status: 503 }))
    ),
    NOT_READY_503
  );
  assert.equal(excerpt("  \n "), "an empty body");
  assert.equal(excerpt(`a\n${"b".repeat(200)}`).length, 123);
});
