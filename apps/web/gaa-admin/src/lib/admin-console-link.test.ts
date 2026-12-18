import { describe, expect, it } from "vitest";
import { adminConsoleHref } from "./admin-console-link";

describe("adminConsoleHref", () => {
  it("maps the portal host to the sibling admin host", () => {
    expect(adminConsoleHref("gms.barrels.gd", "/roles")).toBe(
      "https://admin.barrels.gd/roles"
    );
    expect(adminConsoleHref("gms.staging.barrels.gd", "/access-reviews")).toBe(
      "https://admin.staging.barrels.gd/access-reviews"
    );
  });

  it("returns undefined for local or unknown hosts", () => {
    expect(adminConsoleHref("localhost:3001", "/roles")).toBeUndefined();
    expect(
      adminConsoleHref("gms.barrels.gd.evil.test", "/roles")
    ).toBeUndefined();
    expect(adminConsoleHref(null, "/roles")).toBeUndefined();
  });
});
