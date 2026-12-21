import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  accessHeadersFor,
  cleanUrl,
  onStagingHost,
  parseAccessToken,
  parseSetCookie,
  redact,
  routeAccessRequest,
} from "./capture.mjs";
import {
  buildComment,
  findStickyComment,
  MARKER,
  pickHighlights,
} from "./comment.mjs";
import {
  collectTraces,
  escapeHtml,
  renderFilmstrip,
  summariseRun,
  traceViewerUrl,
  writeFilmstrip,
} from "./filmstrip.mjs";
import { parseFlowFile, stepLabel } from "./flows.mjs";
import { parseArgs } from "./run.mjs";

const RE_0 = /--base-url/u;
const RE_1 = /--pr/u;
const RE_2 = /1\.50 s/u;
const RE_3 = /2 hops/u;
const RE_4 = /\| bookings \| Storefront <b> \| 2 \|/u;
const RE_5 = /^<!doctype html>/u;
const RE_6 = /307 https:\/\/x\.test\/a/u;
const RE_7 = /abcdef012/u;
const RE_8 = /duplicate id/u;
const RE_9 = /expect needs/u;
const RE_10 = /first step must be goto/u;
const RE_11 = /kebab/u;
const RE_12 = /non-empty/u;
const RE_13 = /s-phone-trace\.zip/u;
const RE_14 = /start with/u;
const RE_15 = /unknown action/u;

const OWNER_NAME_RE = /owner\/name/u;

const goodFile = () => ({
  app: "bookings",
  flows: [
    {
      id: "storefront",
      name: "Storefront",
      steps: [
        { action: "goto", path: "/" },
        { action: "fill", selector: "input", value: "x" },
        { action: "click", selector: "button" },
        { action: "expect", urlContains: "signin" },
      ],
    },
  ],
});

test("parseFlowFile accepts a good file and labels steps", () => {
  const parsed = parseFlowFile(goodFile());
  assert.equal(parsed.flows[0].steps.length, 4);
  assert.equal(stepLabel(parsed.flows[0].steps[0]), "Open /");
});

test("parseFlowFile rejects bad files", () => {
  const bad = (mutate, pattern) => {
    const file = goodFile();
    mutate(file);
    assert.throws(() => parseFlowFile(file), pattern);
  };
  bad((f) => {
    f.flows = [];
  }, RE_12);
  bad((f) => {
    f.flows[0].steps[0].action = "hover";
  }, RE_15);
  bad((f) => {
    f.flows[0].steps[0].path = "x";
  }, RE_14);
  bad((f) => f.flows[0].steps.reverse(), RE_10);
  bad((f) => {
    f.flows[0].steps[3] = { action: "expect" };
  }, RE_9);
  bad((f) => f.flows.push({ ...f.flows[0] }), RE_8);
  bad((f) => {
    f.flows[0].id = "Bad Id";
  }, RE_11);
});

const manifest = () => ({
  baseUrls: { bookings: "https://x.test" },
  flows: [
    {
      app: "bookings",
      id: "storefront",
      name: "Storefront <b>",
      runs: [
        {
          steps: [
            {
              durationMs: 1500,
              hops: [
                { status: 307, url: "https://x.test/a" },
                { status: 200, url: "https://x.test/b" },
              ],
              label: "Open",
              screenshot: "bookings/s-phone-01.png",
            },
            {
              consoleErrors: ["boom <x>"],
              durationMs: 400,
              hops: [],
              label: "Then",
              networkErrors: ["500 https://x.test/api"],
              screenshot: "bookings/s-phone-02.png",
            },
          ],
          trace: "bookings/s-phone-trace.zip",
          viewport: { height: 844, name: "phone", width: 390 },
        },
      ],
    },
  ],
  generatedAt: "2026-12-15T00:00:00Z",
  title: "PR #1 review page",
});

test("summariseRun counts hops, errors, time and the slowest step", () => {
  const totals = summariseRun(manifest().flows[0].runs[0]);
  assert.equal(totals.hops, 2);
  assert.equal(totals.errors, 2);
  assert.equal(totals.totalMs, 1900);
  assert.equal(totals.slowest.label, "Open");
});

test("renderFilmstrip escapes text and shows hops, timings and the trace", () => {
  const html = renderFilmstrip(manifest());
  assert.match(html, RE_6);
  assert.match(html, RE_2);
  assert.match(html, RE_3);
  assert.match(html, RE_13);
  assert.ok(!html.includes("Storefront <b>"));
  assert.ok(!html.includes("boom <x>"));
  assert.equal(escapeHtml(`<'"&>`), "&lt;&#39;&quot;&amp;&gt;");
});

test("writeFilmstrip writes index.html and manifest.json", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "review-page-")), "pr-1", "abc");
  const file = writeFilmstrip(dir, manifest());
  assert.match(readFileSync(file, "utf8"), RE_5);
  assert.equal(
    JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).title,
    "PR #1 review page"
  );
});

test("buildComment has the marker, the link and described screens", () => {
  const body = buildComment({
    manifest: manifest(),
    sha: "abcdef0123456789",
    url: "http://h/review/pr-1/abc/",
  });
  assert.ok(body.startsWith(MARKER));
  assert.ok(body.includes("http://h/review/pr-1/abc/"));
  assert.match(body, RE_4);
  assert.match(body, RE_7);
  const picks = pickHighlights(manifest());
  assert.ok(picks.length >= 1 && picks.length <= 6);
});

test("cleanUrl strips basic-auth userinfo", () => {
  assert.equal(
    cleanUrl("https://u:p@a.staging.barrels.gd/x?y=1"),
    "https://a.staging.barrels.gd/x?y=1"
  );
});

const TOKEN = {
  clientId: "access-test-id-01",
  clientSecret: "access-test-secret-01",
};

test("accessHeadersFor sends the token only to https staging hosts", () => {
  assert.deepEqual(accessHeadersFor("https://a.staging.barrels.gd/x", TOKEN), {
    "CF-Access-Client-Id": "access-test-id-01",
    "CF-Access-Client-Secret": "access-test-secret-01",
  });
  assert.ok(accessHeadersFor("https://staging.barrels.gd/", TOKEN));
  for (const url of [
    "http://a.staging.barrels.gd/",
    "https://a.staging.barrels.gd:8443/",
    "https://u:p@a.staging.barrels.gd/",
    "https://staging.barrels.gd.evil.example/",
    "https://evilstaging.barrels.gd/",
    "https://barrels.gd/",
    "http://localhost:3000/",
    "not a url",
  ]) {
    assert.equal(accessHeadersFor(url, TOKEN), undefined, url);
  }
  assert.equal(
    accessHeadersFor("https://a.staging.barrels.gd/", undefined),
    undefined
  );
});

test("onStagingHost matches the smoke-test rules", () => {
  assert.equal(onStagingHost("https://auth.staging.barrels.gd/"), true);
  assert.equal(onStagingHost("https://evil.example/"), false);
});

test("parseAccessToken reads id and secret from two lines", () => {
  assert.deepEqual(parseAccessToken("id-1\nsecret-1\n"), {
    clientId: "id-1",
    clientSecret: "secret-1",
  });
  assert.equal(parseAccessToken("only-one"), undefined);
  assert.equal(parseAccessToken(undefined), undefined);
});

test("parseArgs needs a PR and a target", () => {
  assert.throws(() => parseArgs(["--staging"]), RE_1);
  assert.throws(() => parseArgs(["--pr", "1"]), RE_0);
  const options = parseArgs([
    "--pr",
    "7",
    "--base-url",
    "http://h",
    "--no-comment",
  ]);
  assert.deepEqual(
    [options.pr, options.apps, options.comment],
    [7, ["bookings"], false]
  );
});

test("redact removes userinfo from free text", () => {
  assert.equal(
    redact("fail https://u:p@h.test/x and //a:b@c"),
    "fail https://h.test/x and //c"
  );
});

test("parseArgs rejects a malformed --repo", () => {
  assert.throws(
    () => parseArgs(["--pr", "1", "--staging", "--repo", "a/b; rm"]),
    OWNER_NAME_RE
  );
});

test("findStickyComment ignores other authors and quoted markers", () => {
  const comments = [
    { body: `${MARKER} spoof`, id: 1, user: { login: "someone" } },
    { body: `quote ${MARKER}`, id: 2, user: { login: "me" } },
    { body: `${MARKER} real`, id: 3, user: { login: "me" } },
  ];
  assert.equal(findStickyComment(comments, "me").id, 3);
  assert.equal(findStickyComment(comments, "nobody"), undefined);
});

test("traceViewerUrl encodes the zip url for trace.playwright.dev", () => {
  assert.equal(
    traceViewerUrl("http://h/review/pr-1/abc/bookings/a b-trace.zip"),
    "https://trace.playwright.dev/?trace=http%3A%2F%2Fh%2Freview%2Fpr-1%2Fabc%2Fbookings%2Fa%20b-trace.zip"
  );
});

test("collectTraces lists one entry per run that kept a trace", () => {
  const traces = collectTraces(manifest());
  assert.equal(traces.length, 1);
  assert.equal(traces[0].trace, "bookings/s-phone-trace.zip");
  assert.equal(traces[0].viewport, "phone");
});

test("buildComment links each trace and how to open it", () => {
  const body = buildComment({
    manifest: manifest(),
    sha: "abcdef0123456789",
    url: "http://h/review/pr-1/abc/",
  });
  assert.ok(
    body.includes("http://h/review/pr-1/abc/bookings/s-phone-trace.zip")
  );
  assert.ok(body.includes("https://trace.playwright.dev/?trace="));
  assert.ok(body.includes("npx playwright show-trace"));
});

test("buildComment says traces are off when no run kept one", () => {
  const m = manifest();
  for (const flow of m.flows)
    for (const run of flow.runs) run.trace = undefined;
  const body = buildComment({
    manifest: m,
    sha: "abcdef0123456789",
    url: "http://h/r/",
  });
  assert.ok(body.includes("Traces are off"));
  assert.ok(!body.includes("trace.playwright.dev"));
});

test("a staging redirect off-staging: the next hop gets no token", async () => {
  const seen = [];
  const fetchImpl = (url, init) => {
    seen.push({ init, url });
    return Promise.resolve(Response.redirect("https://barrels.gd/next", 302));
  };
  const first = await routeAccessRequest(
    {
      body: null,
      headers: { accept: "text/html" },
      method: "GET",
      url: "https://a.staging.barrels.gd/",
    },
    TOKEN,
    fetchImpl
  );
  assert.equal(first.kind, "fulfill");
  assert.equal(first.status, 302);
  assert.equal(first.headers.location, "https://barrels.gd/next");
  assert.equal(seen[0].init.redirect, "manual");
  assert.equal(
    seen[0].init.headers["CF-Access-Client-Id"],
    "access-test-id-01"
  );
  const next = await routeAccessRequest(
    { body: null, headers: {}, method: "GET", url: first.headers.location },
    TOKEN,
    fetchImpl
  );
  assert.equal(next.kind, "fallback");
  assert.equal(seen.length, 1);
});

test("a failed staging fetch aborts without the token in any error", async () => {
  const decision = await routeAccessRequest(
    {
      body: null,
      headers: {},
      method: "GET",
      url: "https://a.staging.barrels.gd/",
    },
    TOKEN,
    () => Promise.reject(new Error("access-test-secret-01"))
  );
  assert.deepEqual(decision, { kind: "abort" });
});

test("Set-Cookie keeps every flag; a forwarded request keeps the Cookie header", async () => {
  const seen = [];
  const headers = new Headers();
  headers.append(
    "set-cookie",
    "sid=abc; Path=/app; HttpOnly; SameSite=Lax; Secure; Max-Age=60"
  );
  const fetchImpl = (_url, init) => {
    seen.push(init);
    return Promise.resolve(new Response("ok", { headers, status: 200 }));
  };
  const decision = await routeAccessRequest(
    {
      body: null,
      headers: { cookie: "prior=1" },
      method: "GET",
      url: "https://a.staging.barrels.gd/",
    },
    TOKEN,
    fetchImpl
  );
  assert.equal(seen[0].headers.cookie, "prior=1");
  assert.equal(decision.setCookies.length, 1);
  const cookie = parseSetCookie(
    decision.setCookies[0],
    "https://a.staging.barrels.gd/",
    0
  );
  assert.deepEqual(cookie, {
    domain: "a.staging.barrels.gd",
    expires: 60,
    httpOnly: true,
    name: "sid",
    path: "/app",
    sameSite: "Lax",
    secure: true,
    value: "abc",
  });
  assert.equal(
    parseSetCookie("x=1; Domain=evil.example", "https://a.staging.barrels.gd/"),
    null
  );
});
