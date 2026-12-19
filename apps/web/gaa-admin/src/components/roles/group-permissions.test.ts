import { describe, expect, it } from "vitest";
import { domainLabel, groupPermissions } from "./group-permissions";

const CATALOG = [
  { key: "cap.alert.publish" },
  { key: "aviationmet.warnings.issue" },
  { key: "cap.alert.cancel" },
  { key: "aviationmet.warnings.cancel" },
  { key: "feature_flags.write" },
  { key: null },
  { key: "cap.alert.cancel" },
];

describe("groupPermissions", () => {
  it("groups by key prefix with human labels, sorted", () => {
    const groups = groupPermissions(CATALOG);
    expect(groups.map((g) => g.label)).toEqual([
      "Aviation meteorology",
      "CAP warnings",
      "Feature flags",
    ]);
    expect(groups[1]?.permissions.map((p) => p.key)).toEqual([
      "cap.alert.cancel",
      "cap.alert.publish",
    ]);
  });

  it("lists every key exactly once and drops empty keys", () => {
    const keys = groupPermissions(CATALOG).flatMap((g) =>
      g.permissions.map((p) => p.key)
    );
    expect(keys.toSorted()).toEqual(
      [...new Set(CATALOG.map((p) => p.key).filter(Boolean))].toSorted()
    );
  });

  it("labels an unknown prefix readably", () => {
    expect(domainLabel("feature_flags")).toBe("Feature flags");
    // A prefix named like a built-in property must not resolve to it.
    expect(domainLabel("constructor")).toBe("Constructor");
    expect(domainLabel("__proto__")).toBe("Proto");
  });
});
