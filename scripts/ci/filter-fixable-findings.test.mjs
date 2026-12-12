import assert from "node:assert/strict";
import test from "node:test";
import { filterFixable } from "./filter-fixable-findings.mjs";

const vuln = (id, FixedVersion) => ({
  VulnerabilityID: id,
  PkgName: "p",
  InstalledVersion: "1",
  Severity: "HIGH",
  ...(FixedVersion === undefined ? {} : { FixedVersion }),
});

test("keeps only findings with a non-empty fixed version", () => {
  const input = {
    SchemaVersion: 2,
    Results: [
      {
        Target: "a",
        Vulnerabilities: [
          vuln("CVE-1", "2"),
          vuln("CVE-2"),
          vuln("CVE-3", ""),
          vuln("CVE-4", "  "),
        ],
      },
      { Target: "b" },
    ],
  };
  const out = filterFixable(input);
  assert.deepEqual(
    out.Results[0].Vulnerabilities.map((v) => v.VulnerabilityID),
    ["CVE-1"]
  );
  assert.equal(out.Results[1].Target, "b");
  assert.equal(input.Results[0].Vulnerabilities.length, 4);
});

test("rejects a non-object report", () => {
  assert.throws(() => filterFixable([]));
});
