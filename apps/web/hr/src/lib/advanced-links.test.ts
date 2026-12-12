import { describe, expect, it } from "vitest";
import { ADVANCED_LINKS, portalHref } from "./advanced-links";

describe("portalHref", () => {
  it("joins a portal path onto the portal origin", () => {
    expect(portalHref("https://gms.barrels.gd/", "/hr/payroll")).toBe(
      "https://gms.barrels.gd/hr/payroll"
    );
  });

  it("drops a path on the portal address and keeps only the origin", () => {
    expect(portalHref("https://gms.barrels.gd/x/y", "/hr-setup")).toBe(
      "https://gms.barrels.gd/hr-setup"
    );
  });

  it("refuses an empty, malformed or non-http address", () => {
    expect(portalHref(undefined, "/hr")).toBeUndefined();
    expect(portalHref("not a url", "/hr")).toBeUndefined();
    expect(portalHref("javascript:alert(1)", "/hr")).toBeUndefined();
  });

  it("lists portal paths that start with a slash", () => {
    for (const link of ADVANCED_LINKS) {
      expect(link.path.startsWith("/")).toBe(true);
    }
  });
});
