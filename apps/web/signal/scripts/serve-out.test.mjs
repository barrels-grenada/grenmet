import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  containerHeaderEntries,
  headerEntries,
  listenPort,
  reportUrlFromDsn,
  resolveStaticFile,
  withRuntimeReporting,
} from "./serve-out.mjs";

test("listens on --port, then PORT, then 3004", () => {
  assert.equal(
    listenPort(["node", "serve-out.mjs", "--port", "3004"], {}),
    3004
  );
  assert.equal(listenPort(["node", "serve-out.mjs"], { PORT: "8080" }), 8080);
  assert.equal(listenPort(["node", "serve-out.mjs"], {}), 3004);
  assert.equal(
    listenPort(["node", "serve-out.mjs", "--port", "4000"], { PORT: "8080" }),
    4000
  );
});

const INVALID_PORT = /Invalid port/u;

test("refuses a port that is not a number in range", () => {
  assert.throws(
    () => listenPort(["node", "x", "--port", "abc"], {}),
    INVALID_PORT
  );
  assert.throws(
    () => listenPort(["node", "x"], { PORT: "70000" }),
    INVALID_PORT
  );
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "signal-out-"));
  writeFileSync(path.join(root, "index.html"), "home");
  writeFileSync(path.join(root, "quickstart.html"), "quickstart");
  writeFileSync(path.join(root, "404.html"), "missing");
  mkdirSync(path.join(root, "appendix"));
  writeFileSync(path.join(root, "appendix", "index.html"), "appendix");
  mkdirSync(path.join(root, "_next"));
  writeFileSync(path.join(root, "_next", "app.js"), "js");
  writeFileSync(path.join(root, "secret.txt"), "outside-of-the-site");
  return root;
}

test("a trailing slash names the same page as the bare path", () => {
  const root = fixture();
  assert.equal(
    resolveStaticFile(root, "/quickstart/"),
    path.join(root, "quickstart.html")
  );
  assert.equal(
    resolveStaticFile(root, "/appendix/"),
    path.join(root, "appendix", "index.html")
  );
  assert.equal(resolveStaticFile(root, "/"), path.join(root, "index.html"));
});

test("maps / and /page to the exported HTML files", () => {
  const root = fixture();
  assert.equal(resolveStaticFile(root, "/"), path.join(root, "index.html"));
  assert.equal(
    resolveStaticFile(root, "/quickstart"),
    path.join(root, "quickstart.html")
  );
  assert.equal(
    resolveStaticFile(root, "/appendix/"),
    path.join(root, "appendix", "index.html")
  );
});

test("serves assets and ignores query strings", () => {
  const root = fixture();
  assert.equal(
    resolveStaticFile(root, "/_next/app.js?v=1"),
    path.join(root, "_next", "app.js")
  );
});

test("returns null for unknown paths and for paths that leave the export", () => {
  const root = fixture();
  assert.equal(resolveStaticFile(root, "/nothing-here"), null);
  assert.equal(resolveStaticFile(root, "/../secret.txt"), null);
  assert.equal(resolveStaticFile(root, "/%E0%A4%A"), null);
});

test("reads the indented header lines of _headers", () => {
  const entries = headerEntries(
    "/*\n  X-Frame-Options: DENY\n  Content-Security-Policy-Report-Only: default-src 'self'; img-src data:\n"
  );
  assert.deepEqual(entries, [
    ["X-Frame-Options", "DENY"],
    [
      "Content-Security-Policy-Report-Only",
      "default-src 'self'; img-src data:",
    ],
  ]);
});

test("the container leaves Traefik's security headers to Traefik, so each appears once", () => {
  const entries = headerEntries(
    "/*\n  Strict-Transport-Security: max-age=31536000\n  X-Frame-Options: DENY\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Permissions-Policy: camera=()\n  Content-Security-Policy-Report-Only: default-src 'self'\n"
  );
  assert.deepEqual(
    containerHeaderEntries(entries).map(([key]) => key),
    ["Content-Security-Policy-Report-Only"]
  );
});

const PRODUCTION_REPORT =
  "https://o1.ingest.sentry.io/api/11/security/?sentry_key=prodkey&sentry_environment=production";
const STAGING_DSN = "https://stagingkey@o1.ingest.sentry.io/22";
const BAKED = [
  [
    "Content-Security-Policy-Report-Only",
    `default-src 'self'; connect-src 'self' https://o1.ingest.sentry.io; report-uri ${PRODUCTION_REPORT}; report-to csp-endpoint`,
  ],
  ["Reporting-Endpoints", `csp-endpoint="${PRODUCTION_REPORT}"`],
];

test("a staging container reports to its own Sentry project", () => {
  const entries = withRuntimeReporting(BAKED, {
    NEXT_PUBLIC_SENTRY_DSN: STAGING_DSN,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: "staging",
  });
  const staging =
    "https://o1.ingest.sentry.io/api/22/security/?sentry_key=stagingkey&sentry_environment=staging";
  assert.deepEqual(entries[1], [
    "Reporting-Endpoints",
    `csp-endpoint="${staging}"`,
  ]);
  assert.ok(entries[0][1].includes(`report-uri ${staging}`));
  assert.ok(!entries[0][1].includes("prodkey"));
});

test("a container without a runtime DSN sends no report endpoint", () => {
  const entries = withRuntimeReporting(BAKED, {});
  assert.equal(entries.length, 1);
  assert.ok(!entries[0][1].includes("report-uri"));
  assert.ok(!entries[0][1].includes("report-to"));
  assert.ok(!entries[0][1].includes("prodkey"));
  assert.ok(entries[0][1].includes("connect-src"));
});

test("headers without a report endpoint are left as they are", () => {
  const plain = [["X-Frame-Options", "DENY"]];
  assert.equal(withRuntimeReporting(plain, {}), plain);
});

test("the report URL comes from a https DSN only", () => {
  assert.equal(reportUrlFromDsn("not a url"), null);
  assert.equal(reportUrlFromDsn("http://k@h.test/1"), null);
  assert.equal(reportUrlFromDsn("https://h.test/1"), null);
  assert.equal(
    reportUrlFromDsn("https://k@h.test/9"),
    "https://h.test/api/9/security/?sentry_key=k"
  );
});

test("a $ in the DSN is copied as text, not expanded", () => {
  const entries = withRuntimeReporting(BAKED, {
    NEXT_PUBLIC_SENTRY_DSN: "https://k$&k@o1.ingest.sentry.io/22",
  });
  assert.ok(entries[0][1].includes("sentry_key=k%24%26k"));
  assert.ok(!entries[0][1].includes("prodkey"));
});

test("a project id that is not digits gives no report URL", () => {
  assert.equal(reportUrlFromDsn("https://k@h.test/abc"), null);
  assert.equal(reportUrlFromDsn("https://k@h.test/1a"), null);
});

test("a path prefix in the DSN is kept", () => {
  assert.equal(
    reportUrlFromDsn("https://k@h.test/sentry/9"),
    "https://h.test/sentry/api/9/security/?sentry_key=k"
  );
});

test("a legacy key:secret DSN never puts the secret in the report URL", () => {
  const url = reportUrlFromDsn("https://pub:topsecret@h.test/9");
  assert.equal(url, "https://h.test/api/9/security/?sentry_key=pub");
});

test("an enforcing policy header is rewritten like the report-only one", () => {
  const entries = withRuntimeReporting(
    [["Content-Security-Policy", BAKED[0][1]], BAKED[1]],
    { NEXT_PUBLIC_SENTRY_DSN: STAGING_DSN }
  );
  assert.ok(!entries[0][1].includes("prodkey"));
  assert.ok(entries[0][1].includes("sentry_key=stagingkey"));
  const dropped = withRuntimeReporting(
    [["Content-Security-Policy", BAKED[0][1]], BAKED[1]],
    {}
  );
  assert.ok(!dropped[0][1].includes("report-uri"));
});
