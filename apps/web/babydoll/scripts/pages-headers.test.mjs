import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { withCspReporting } from "../../../../scripts/ops/csp-report-headers.mjs";
import { ONLINE_BOOKING_URL } from "../src/data/site.ts";
import {
  rewriteTestCopy,
  TEST_BOOKING_URL,
  withTestBooking,
} from "./test-copy.mjs";

const base = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);

test("the headers stay report-only with no report address (#2348)", () => {
  assert.ok(
    !base.split("\n").some((l) => l.startsWith("  Content-Security-Policy:"))
  );
  const text = withCspReporting(base);
  const policy = text
    .split("\n")
    .find((l) => l.startsWith("  Content-Security-Policy-Report-Only:"));
  assert.ok(policy);
  assert.equal(text, base);
});

const redirects = readFileSync(
  new URL("../public/_redirects", import.meta.url),
  "utf8"
);

function builtSite(t) {
  const directory = mkdtempSync(join(tmpdir(), "babydoll-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const page = join(directory, "contact", "index.html");
  mkdirSync(join(directory, "contact"));
  writeFileSync(
    page,
    `<a href="${ONLINE_BOOKING_URL}">Book</a><a href="https://barrels.gd/">Barrels</a>`
  );
  writeFileSync(join(directory, "_redirects"), redirects);
  return {
    directory,
    read: () => ({
      page: readFileSync(page, "utf8"),
      redirects: readFileSync(join(directory, "_redirects"), "utf8"),
    }),
  };
}

test("a test copy books at the demo studio, on pages and at /book", (t) => {
  for (const branch of ["staging", "dev"]) {
    const site = builtSite(t);
    rewriteTestCopy(site.directory, branch);
    assert.deepEqual(site.read(), {
      page: `<a href="${TEST_BOOKING_URL}">Book</a><a href="https://barrels.staging.barrels.gd/">Barrels</a>`,
      redirects: `/book ${TEST_BOOKING_URL} 302\n/booking/* /contact 302\n`,
    });
  }
});

test("the live build and a local build keep the real address", (t) => {
  for (const branch of ["main", "", undefined]) {
    const site = builtSite(t);
    const before = site.read();
    rewriteTestCopy(site.directory, branch);
    assert.deepEqual(site.read(), before);
  }
});

test("every address the site may book at is replaced", () => {
  for (const real of [
    "https://babydollgnd.as.me",
    "https://bookings.barrels.gd/babydoll-beauty-bar",
  ])
    assert.equal(withTestBooking(`"${real}"`), `"${TEST_BOOKING_URL}"`);
});

test("an unknown booking address in one place stops the build", (t) => {
  for (const [file, place] of [
    ["contact/index.html", "in the pages"],
    ["_redirects", "in _redirects"],
  ]) {
    const site = builtSite(t);
    writeFileSync(join(site.directory, file), "/book https://new.example 302");
    assert.throws(
      () => rewriteTestCopy(site.directory, "staging"),
      (error) => error.message.endsWith(place)
    );
  }
});
