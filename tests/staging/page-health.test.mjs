import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyConsole,
  classifyFailedRequest,
  classifyPageError,
  classifyResponse,
  dedupe,
  formatReport,
  isOwnHost,
  PAGE_HEALTH_ALLOWLIST,
} from "./page-health.ts";

const REPORT_LINE = /^\[csp\] Refused\n {4}at https:\/\/a\/$/u;

test("only barrels.gd hosts are our own", () => {
  assert.equal(isOwnHost("https://api.staging.barrels.gd/x"), true);
  assert.equal(isOwnHost("https://barrels.gd/"), true);
  assert.equal(isOwnHost("https://evilbarrels.gd/"), false);
  assert.equal(isOwnHost("https://www.googletagmanager.com/gtm.js"), false);
  assert.equal(isOwnHost("not a url"), false);
});

test("console errors fail, warnings do not", () => {
  const base = { pageUrl: "https://a.staging.barrels.gd/", url: "" };
  assert.equal(
    classifyConsole({ ...base, type: "warning", text: "meh" }),
    undefined
  );
  assert.equal(
    classifyConsole({ ...base, type: "error", text: "boom" })?.kind,
    "console-error"
  );
});

test("a CSP violation is reported as csp", () => {
  const issue = classifyConsole({
    pageUrl: "https://gms.staging.barrels.gd/",
    url: "https://gms.staging.barrels.gd/",
    type: "error",
    text: "Refused to load the script because it violates the following Content Security Policy directive: script-src",
  });
  assert.equal(issue?.kind, "csp");
});

test("page errors always fail", () => {
  assert.equal(
    classifyPageError("x is not defined", "https://a.barrels.gd/")?.kind,
    "page-error"
  );
});

test("a failed request to our host fails; a cancelled one or a third party does not", () => {
  const own = "https://api.staging.barrels.gd/v1/me";
  assert.equal(
    classifyFailedRequest({
      url: own,
      method: "GET",
      errorText: "net::ERR_CONNECTION_RESET",
    })?.kind,
    "request"
  );
  assert.equal(
    classifyFailedRequest({
      url: own,
      method: "GET",
      errorText: "net::ERR_ABORTED",
    }),
    undefined
  );
  assert.equal(
    classifyFailedRequest({
      url: "https://fonts.googleapis.com/x",
      method: "GET",
      errorText: "net::ERR_FAILED",
    }),
    undefined
  );
});

test("5xx on our host fails; 4xx and third-party 5xx do not", () => {
  const own = "https://events.staging.barrels.gd/";
  assert.equal(
    classifyResponse({ url: own, method: "GET", status: 502 })?.kind,
    "request"
  );
  assert.equal(
    classifyResponse({ url: own, method: "GET", status: 404 }),
    undefined
  );
  assert.equal(
    classifyResponse({ url: "https://x.example/", method: "GET", status: 500 }),
    undefined
  );
});

test("every allowlist entry has a reason and never covers our own hosts", () => {
  for (const entry of PAGE_HEALTH_ALLOWLIST) {
    assert.ok(entry.reason.length > 20);
    assert.ok(entry.kinds.length > 0);
    assert.equal(entry.pattern.test("https://api.staging.barrels.gd/x"), false);
    assert.equal(entry.kinds.includes("page-error"), false);
    assert.equal(entry.kinds.includes("csp"), false);
    assert.equal(entry.kinds.includes("request"), false);
  }
});

test("the Turnstile console noise is allowed", () => {
  assert.equal(
    classifyConsole({
      pageUrl: "https://auth.staging.barrels.gd/",
      url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/x",
      type: "error",
      text: "%c%d font-size:0",
    }),
    undefined
  );
});

test("the report lists each issue once with its source", () => {
  const issue = { kind: "csp", detail: "Refused", source: "https://a/" };
  assert.equal(dedupe([issue, issue]).length, 1);
  assert.match(formatReport([issue, issue]), REPORT_LINE);
});

test("an expected status is not a console error; others still are", () => {
  const message = {
    pageUrl: "https://a.staging.barrels.gd/x",
    url: "https://a.staging.barrels.gd/x",
    type: "error",
    text: "Failed to load resource: the server responded with a status of 404 ()",
  };
  assert.equal(classifyConsole(message, [404]), undefined);
  assert.equal(classifyConsole(message, [401])?.kind, "console-error");
  assert.equal(classifyConsole(message)?.kind, "console-error");
});

const encodePart = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
// Built at runtime so no JWT-shaped literal sits in source (secret scan).
const JWT = [
  encodePart({ alg: "HS256" }),
  encodePart({ sub: "1234567890" }),
  "abcdefghijklmnopqrstuv",
].join(".");

test("reports carry no query, fragment, email or token strings", () => {
  const issues = [
    classifyConsole({
      pageUrl:
        "https://auth.staging.barrels.gd/auth/callback?code=x&state=y#token=abc",
      url: "https://auth.staging.barrels.gd/auth/callback?code=x&state=y#token=abc",
      type: "error",
      text: `Failed https://auth.staging.barrels.gd/auth/callback?code=secretcode&state=y#token=hashtok for jane.doe@example.com Authorization: Bearer abc.def-123 ${JWT} 0123456789abcdef0123456789abcdef`,
    }),
    classifyPageError(
      `boom ${JWT}`,
      "https://a.staging.barrels.gd/p?email=a@b.co"
    ),
    classifyFailedRequest({
      url: "https://api.staging.barrels.gd/v1/x?code=x#frag",
      method: "GET",
      errorText: "net::ERR_FAILED",
    }),
    classifyResponse({
      url: "https://api.staging.barrels.gd/v1/y?state=y",
      method: "POST",
      status: 500,
    }),
  ];
  const report = formatReport(issues);
  for (const leak of [
    "code=",
    "state=",
    "#token",
    "#frag",
    "token=",
    "secretcode",
    "hashtok",
    "jane.doe",
    "@example.com",
    "Bearer abc",
    "eyJ",
    "0123456789abcdef0123",
    "email=",
  ]) {
    assert.equal(report.includes(leak), false, leak);
  }
  assert.ok(report.includes("/auth/callback\n"));
});

test("our own console.error naming the Turnstile URL still fails", () => {
  const issue = classifyConsole({
    pageUrl: "https://auth.staging.barrels.gd/",
    url: "https://auth.staging.barrels.gd/_next/app.js",
    type: "error",
    text: "load failed: https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/x",
  });
  assert.equal(issue?.kind, "console-error");
  const spoof = classifyConsole({
    pageUrl: "https://auth.staging.barrels.gd/",
    url: "https://evil.example/?u=https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x",
    type: "error",
    text: "x",
  });
  assert.equal(spoof?.kind, "console-error");
});
