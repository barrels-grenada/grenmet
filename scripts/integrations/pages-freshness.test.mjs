import assert from "node:assert/strict";
import test from "node:test";
import { readCatalogue } from "./catalogue.mjs";
import {
  freshnessFindings,
  gitMissedChange,
  readProjects,
} from "./pages-freshness.mjs";

const catalogue = readCatalogue();
const project = (domain, commit = "abcdef1") => ({
  canonical_deployment: {
    created_on: "2026-11-18T12:00:00Z",
    deployment_trigger: { metadata: { commit_hash: commit } },
  },
  domains: ["site.pages.dev", domain],
});
const HTTP_ERROR = /HTTP 403/u;

test("a site older than its code is reported with its date", () => {
  const asked = [];
  const findings = freshnessFindings(
    [project("scan.barrels.gd"), project("games.staging.barrels.gd")],
    catalogue,
    (...args) => asked.push(args) === 1
  );
  assert.deepEqual(findings, [
    "scan.barrels.gd: the version of 2026-11-18 is older than its code on main",
  ]);
  assert.deepEqual(asked, [
    ["abcdef1", "main", "printix"],
    ["abcdef1", "staging", "games"],
  ]);
});

test("unknown addresses, missing versions and unreadable commits are reported", () => {
  const never = () => false;
  const [unknown] = freshnessFindings(
    [project("taxi.barrels.gd")],
    catalogue,
    never
  );
  assert.ok(unknown.includes("no service in the catalogue"));
  const [empty] = freshnessFindings(
    [{ domains: ["park.staging.barrels.gd"] }],
    catalogue,
    never
  );
  assert.ok(empty.includes("no version is published"));
  const [byHand] = freshnessFindings(
    [project("scan.barrels.gd", "--output=x")],
    catalogue,
    never
  );
  assert.ok(byHand.includes("check it by hand"));
});

test("a project without an address of its own is left out", () => {
  assert.deepEqual(
    freshnessFindings([{ domains: ["old.pages.dev"] }], catalogue, () => true),
    []
  );
});

test("git is never given anything but a commit and a known branch", () => {
  assert.equal(gitMissedChange("--output=x", "main", "games"), null);
  assert.equal(gitMissedChange("abcdef1", "dev", "games"), null);
  assert.equal(gitMissedChange("0000000", "main", "games"), null);
});

test("every page of projects is read, and a refusal stops the check", async () => {
  const pages = [];
  const request = (url) => {
    pages.push(url);
    return Promise.resolve({
      json: async () => ({
        result: [{ name: `p${pages.length}` }],
        result_info: { total_pages: 2 },
      }),
      ok: true,
    });
  };
  assert.equal((await readProjects("account", "token", request)).length, 2);
  await assert.rejects(
    readProjects("a", "t", async () => ({ ok: false, status: 403 })),
    HTTP_ERROR
  );
});
