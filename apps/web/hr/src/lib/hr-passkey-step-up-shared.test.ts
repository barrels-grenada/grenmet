import { describe, expect, it } from "vitest";
import { safeReturnPath } from "./hr-passkey-step-up-shared";

describe("safeReturnPath", () => {
  it("keeps a same-site path", () => {
    expect(safeReturnPath("/gms/payroll/rates")).toBe("/gms/payroll/rates");
  });

  it.each([
    null,
    "//evil.test",
    "/\\evil.test",
    "/\t/evil.test",
    "/\n/evil.test",
    "https://evil.test",
  ])("sends %j to the home page", (value) => {
    expect(safeReturnPath(value)).toBe("/");
  });
});
