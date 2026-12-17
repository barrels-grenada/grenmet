import { describe, expect, it } from "vitest";
import {
  isPasskeyStepUpAction,
  safeReturnPath,
} from "./passkey-step-up-shared";

describe("safeReturnPath", () => {
  it("keeps a same-site path with its query", () => {
    expect(safeReturnPath("/hr/payroll?x=1")).toBe("/hr/payroll?x=1");
  });

  it.each([
    null,
    "",
    "https://evil.test",
    "//evil.test",
    "/\\evil.test",
    "/\t/evil.test",
    "/\n/evil.test",
    "/\r/evil.test",
  ])("sends %j to the home page", (value) => {
    expect(safeReturnPath(value)).toBe("/");
  });
});

describe("isPasskeyStepUpAction", () => {
  it("accepts only the two keys this app asks for", () => {
    expect(isPasskeyStepUpAction("view_pay")).toBe(true);
    expect(isPasskeyStepUpAction("other_admin")).toBe(true);
    expect(isPasskeyStepUpAction("move_money")).toBe(false);
    expect(isPasskeyStepUpAction(undefined)).toBe(false);
  });
});
