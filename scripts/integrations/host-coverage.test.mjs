import assert from "node:assert/strict";
import test from "node:test";
import {
  coverageProblems,
  openPoints,
  pythonHosts,
  readInputs,
} from "./host-coverage.mjs";

const copyInputs = () => {
  const inputs = readInputs();
  return {
    ...inputs,
    folders: [...inputs.folders],
    hosts: structuredClone(inputs.hosts),
  };
};
const has = (inputs, text) =>
  coverageProblems(inputs).some((problem) => problem.includes(text));

test("every address is in the catalogue, with a document and an owner", () => {
  assert.deepEqual(coverageProblems(readInputs()), []);
});

test("the host lists are read from the rules file", () => {
  const { hosts } = readInputs();
  for (const host of ["weather", "gmspro", "api", "cms", "mail", "hr"]) {
    assert.ok(hosts.production.includes(host), host);
    assert.ok(hosts.staging.includes(host), host);
  }
  assert.ok(hosts.staging.includes("learn"));
  assert.throws(() => pythonHosts("", "PUBLIC_HOSTS"));
});

test("a new address or app folder without a service fails", () => {
  const inputs = copyInputs();
  inputs.hosts.staging.push("taxi");
  inputs.folders.push("taxi");
  assert.ok(has(inputs, "taxi.staging.barrels.gd is in the Cloudflare"));
  assert.ok(has(inputs, "taxi has an app folder"));
});

test("a service without an entry, owner, document or Sentry reason fails", () => {
  const inputs = copyInputs();
  const { services } = inputs.coverage;
  services.hr = undefined;
  services.ops.owner = "";
  services.auth.document = null;
  services.cms.document = "docs/not-there.md";
  inputs.catalogue.services.find(
    (service) => service.id === "learn"
  ).environments.production.sentry.reason = "";
  assert.ok(has(inputs, "hr has no entry"));
  assert.ok(has(inputs, "ops has no owner"));
  assert.ok(has(inputs, "auth has no document"));
  assert.ok(has(inputs, "docs/not-there.md does not exist"));
  assert.ok(has(inputs, "learn has no error reporting and no reason"));
});

test("an exception needs a reason and a date, and goes when it is not needed", () => {
  const inputs = copyInputs();
  inputs.coverage.exceptions[0].until = undefined;
  inputs.coverage.hosts.push({
    environment: "staging",
    host: "hr",
    reason: "",
    until: null,
  });
  assert.ok(has(inputs, "needs a reason and an end date"));
  assert.ok(has(inputs, "hr.staging.barrels.gd is in the catalogue now"));
});

test("a past end date is reported but is not a problem", () => {
  const inputs = readInputs();
  assert.ok(openPoints(inputs, "2999-01-01").expired.length > 0);
  assert.deepEqual(openPoints(inputs, "2026-12-27").expired, []);
  assert.deepEqual(coverageProblems(inputs), []);
});
