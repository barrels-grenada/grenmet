import assert from "node:assert/strict";
import dns from "node:dns";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "@playwright/test";
import { accessRouteHandler } from "./access-headers.ts";

// A real Chromium against local servers on names under `.localhost`, which are
// the loopback by definition (RFC 6761). Chromium answers them itself. The route
// handler's requests go through Node, which asks the system, and not every system
// knows them: under WSL the question goes out to Windows and comes back "not
// found" about one time in three. So the test answers them itself (below). The
// policy (http, one port) is test-only; production keeps https on the default
// port. The test skips where no Chromium is installed.
const DOMAIN = "staging.localhost";
const CREDENTIALS = {
  clientId: "access-test-client-id-01",
  clientSecret: "access-test-client-secret-01",
};
const TOKEN_ID_HEADER = "cf-access-client-id";
const COOKIE_NAME = /^(?:nav|fetchc)=/u;

function findChromium() {
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return;
  for (const dir of readdirSync(cache).sort().reverse()) {
    if (!dir.startsWith("chromium_headless_shell")) continue;
    for (const sub of ["chrome-headless-shell-linux64", "chrome-linux"]) {
      for (const bin of ["chrome-headless-shell", "headless_shell", "chrome"]) {
        const path = join(cache, dir, sub, bin);
        if (existsSync(path)) return path;
      }
    }
  }
  const configured = chromium.executablePath();
  if (existsSync(configured)) return configured;
}

// Playwright looks names up with dns.promises.lookup, in this process.
const LOOPBACK = { address: "127.0.0.1", family: 4 };
const systemLookup = dns.promises.lookup;
dns.promises.lookup = (name, options) => {
  if (!name.endsWith(".localhost")) return systemLookup(name, options);
  return Promise.resolve(options?.all ? [LOOPBACK] : LOOPBACK);
};

const executablePath = findChromium();
const skip = executablePath ? false : "no Chromium installed";

let server;
let port = 0;
const seen = [];

const url = (host, path) => `http://${host}.localhost:${port}${path}`;
const stagingUrl = (host, path) => `http://${host}.${DOMAIN}:${port}${path}`;
const PROD = "prod";

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function redirect(response, status, location, extra = {}) {
  response.writeHead(status, { location, ...extra });
  response.end();
}

async function handle(request, response) {
  const host = (request.headers.host ?? "").split(":")[0];
  const body = await readBody(request);
  const token = request.headers[TOKEN_ID_HEADER];
  const path = request.url;
  seen.push({ host, path, method: request.method, token, body });
  const staging = host.endsWith(`.${DOMAIN}`);
  // Access: a staging host refuses a request without the token.
  if (staging && token !== CREDENTIALS.clientId) {
    response.writeHead(401).end("access denied");
    return;
  }
  const b = stagingUrl("b", "");
  const prod = url(PROD, "");
  // A switch, not a lookup table: a request path never chooses a function.
  switch (path) {
    case "/ok":
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(
          '<!doctype html><form id="f" method="post" action="/signin"><input name="u" value="x"></form>ok'
        );
      return;
    case "/nav":
      redirect(response, 302, `${b}/landing`, {
        "set-cookie": "nav=1; Path=/",
      });
      return;
    case "/signin":
      redirect(response, 303, `${b}/landing`);
      return;
    case "/to-prod":
      redirect(response, 302, `${prod}/out`);
      return;
    case "/landing":
      response.writeHead(200, { "content-type": "text/html" }).end("landed");
      return;
    case "/api/redirect":
      redirect(response, 302, `${b}/api/final`, {
        "set-cookie": "fetchc=1; Path=/",
      });
      return;
    case "/api/see-other":
      redirect(response, 303, `${b}/api/final`);
      return;
    case "/api/temporary":
      redirect(response, 307, `${b}/api/final`);
      return;
    case "/api/to-prod":
      redirect(response, 302, `${prod}/api/out`);
      return;
    case "/api/loop":
      redirect(response, 302, stagingUrl("a", "/api/loop"));
      return;
    case "/api/final":
      response.writeHead(200).end(`${request.method}:${body}`);
      return;
    case "/out":
      response.writeHead(200, { "content-type": "text/html" }).end("prod");
      return;
    case "/api/out":
      response
        .writeHead(200, { "access-control-allow-origin": "*" })
        .end(`${request.method}:${body}`);
      return;
    default:
      response.writeHead(404).end();
  }
}

before(async () => {
  server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  });
  await new Promise((resolve) => server.listen(0, "::", resolve));
  port = server.address().port;
});

after(() => {
  server?.close();
});

async function withBrowser(run, credentials = CREDENTIALS) {
  const used = credentials === null ? undefined : credentials;
  seen.length = 0;
  const browser = await chromium.launch({
    executablePath,
    args: [
      "--no-sandbox",
      "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks",
    ],
  });
  try {
    const context = await browser.newContext();
    await context.route(
      "**/*",
      accessRouteHandler(DOMAIN, used, {
        protocol: "http:",
        ports: [String(port)],
      })
    );
    const page = await context.newPage();
    await run({ context, page });
  } finally {
    await browser.close();
  }
}

function assertTokenOnlyOnStaging() {
  assert.ok(seen.length > 0);
  for (const entry of seen) {
    if (entry.host.endsWith(`.${DOMAIN}`)) {
      assert.equal(
        entry.token,
        CREDENTIALS.clientId,
        `${entry.host}${entry.path}`
      );
    } else {
      assert.equal(entry.token, undefined, `${entry.host}${entry.path}`);
    }
  }
}

test("a staging to staging navigation redirect keeps the token, stores the cookie and ends at the final url", {
  skip,
}, async () => {
  await withBrowser(async ({ context, page }) => {
    await page.goto(stagingUrl("a", "/nav"));
    await page.waitForURL(stagingUrl("b", "/landing"));
    assert.equal(page.url(), stagingUrl("b", "/landing"));
    assert.equal(await page.textContent("body"), "landed");
    const cookies = await context.cookies(stagingUrl("a", "/"));
    assert.ok(cookies.some((c) => c.name === "nav" && c.value === "1"));
    assert.ok(
      seen.some((e) => e.host === `b.${DOMAIN}` && e.path === "/landing")
    );
    assertTokenOnlyOnStaging();
  });
});

test("goto settles on the final page after a redirect", { skip }, async () => {
  await withBrowser(async ({ page }) => {
    await page.goto(stagingUrl("a", "/nav"));
    // No wait: goto itself must have landed on the final url.
    assert.equal(page.url(), stagingUrl("b", "/landing"));
  });
});

test("a form POST answered by a 303 to another staging host lands there with the token", {
  skip,
}, async () => {
  await withBrowser(async ({ page }) => {
    await page.goto(stagingUrl("a", "/ok"));
    await Promise.all([
      page.waitForURL(stagingUrl("b", "/landing")),
      page.evaluate(() => document.getElementById("f").submit()),
    ]);
    assert.equal(await page.textContent("body"), "landed");
    const hop = seen.find((e) => e.path === "/landing");
    assert.equal(hop.method, "GET");
    assert.equal(hop.body, "");
    assertTokenOnlyOnStaging();
  });
});

test("a staging to production redirect never carries the token to production", {
  skip,
}, async () => {
  await withBrowser(async ({ page }) => {
    await page.goto(stagingUrl("a", "/to-prod"));
    assert.equal(page.url(), url(PROD, "/out"));
    const prodHits = seen.filter((e) => e.host === `${PROD}.localhost`);
    assert.equal(prodHits.length, 1);
    assert.equal(prodHits[0].token, undefined);
    assertTokenOnlyOnStaging();
    const everything = JSON.stringify(prodHits);
    assert.ok(!everything.includes(CREDENTIALS.clientSecret));
  });
});

test("fetch redirects between staging hosts are followed in Node with the token and the right method and body", {
  skip,
}, async () => {
  await withBrowser(async ({ context, page }) => {
    await page.goto(stagingUrl("a", "/ok"));
    const run = (path, init) =>
      page.evaluate(
        async ([target, options]) => (await fetch(target, options)).text(),
        [path, init]
      );
    assert.equal(await run("/api/redirect"), "GET:");
    const cookies = await context.cookies(stagingUrl("a", "/"));
    assert.ok(
      cookies.some((c) => COOKIE_NAME.test(`${c.name}=`) && c.name === "fetchc")
    );
    // 303 turns a POST into a GET without a body; 307 keeps method and body.
    assert.equal(
      await run("/api/see-other", { method: "POST", body: "payload" }),
      "GET:"
    );
    assert.equal(
      await run("/api/temporary", { method: "POST", body: "payload" }),
      "POST:payload"
    );
    assertTokenOnlyOnStaging();
  });
});

test("a fetch redirect to production is handed to the browser and carries no token", {
  skip,
}, async () => {
  await withBrowser(async ({ page }) => {
    await page.goto(stagingUrl("a", "/ok"));
    const text = await page.evaluate(async (target) => {
      const res = await fetch(target);
      return res.text();
    }, "/api/to-prod");
    assert.equal(text, "GET:");
    const prodHits = seen.filter((e) => e.host === `${PROD}.localhost`);
    assert.equal(prodHits.length, 1);
    assert.equal(prodHits[0].token, undefined);
    assertTokenOnlyOnStaging();
  });
});

test("a redirect loop stops after a bounded number of hops", {
  skip,
}, async () => {
  await withBrowser(async ({ page }) => {
    await page.goto(stagingUrl("a", "/ok"));
    const failed = await page.evaluate(async () => {
      try {
        await fetch("/api/loop");
        return false;
      } catch {
        return true;
      }
    });
    assert.equal(failed, true);
    assert.ok(seen.filter((e) => e.path === "/api/loop").length <= 12);
  });
});

test("without credentials nothing is sent and the browser is refused", {
  skip,
}, async () => {
  await withBrowser(async ({ page }) => {
    const response = await page.goto(stagingUrl("a", "/ok"));
    assert.equal(response.status(), 401);
    assert.ok(seen.every((e) => e.token === undefined));
  }, null);
});
