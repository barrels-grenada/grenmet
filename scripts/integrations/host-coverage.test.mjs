import assert from "node:assert/strict";
import test from "node:test";
import { coverageProblems, readInputs } from "./host-coverage.mjs";

const TODAY = "2027-01-01";

test("every listed Cloudflare address has coverage", () => {
  const inputs = readInputs();
  assert.ok(inputs.hosts.production.includes("weather.barrels.gd"));
  assert.ok(inputs.hosts.staging.includes("scan.staging.barrels.gd"));
  assert.deepEqual(coverageProblems(inputs, TODAY), []);
});

test("a hostname, owner or runbook missing from the record is reported", () => {
  const inputs = readInputs();
  inputs.hosts.staging.push("unknown.staging.barrels.gd");
  inputs.catalogue.services.find(({ id }) => id === "auth").operationalOwner =
    " ";
  inputs.coverage.runbooks.auth = undefined;
  inputs.coverage.runbooks.cap = "docs/missing.md";
  const problems = coverageProblems(inputs, TODAY);
  for (const problem of [
    "unknown.staging.barrels.gd: no catalogue entry or exception",
    "auth: no operational owner",
    "auth: no runbook or exception",
    "cap: runbook docs/missing.md does not exist",
  ]) {
    assert.ok(problems.includes(problem), problem);
  }
});

test("exceptions need a reason, a current date or permanence, and a listed host", () => {
  const inputs = readInputs();
  inputs.coverage.serviceExceptions.bus.until = "2026-12-31";
  inputs.coverage.hostExceptions["www.barrels.gd"].reason = " ";
  inputs.coverage.hostExceptions["unused.barrels.gd"] = {
    reason: "An unused alias.",
    until: "2027-02-30",
  };
  const problems = coverageProblems(inputs, TODAY);
  for (const problem of [
    "bus: exception expired on 2026-12-31",
    "www.barrels.gd: exception needs a reason and a real end date (null when permanent)",
    "unused.barrels.gd: exception no longer applies to a listed host",
    "unused.barrels.gd: exception needs a reason and a real end date (null when permanent)",
  ]) {
    assert.ok(problems.includes(problem), problem);
  }
});

test("an app without a service, or silent without a reason, is reported", () => {
  const inputs = readInputs();
  inputs.folders.push("taxi");
  inputs.catalogue.services.find(
    ({ id }) => id === "learn"
  ).environments.production.sentry.reason = "";
  const problems = coverageProblems(inputs, TODAY);
  assert.ok(problems.includes("taxi: app folder without a catalogue service"));
  assert.ok(problems.includes("learn: no error reporting and no reason"));
});
