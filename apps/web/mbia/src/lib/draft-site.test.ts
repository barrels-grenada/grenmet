import { describe, expect, it } from "vitest";
import { isDraftBranch } from "@/lib/env";

describe("the draft notice", () => {
  it("shows on the staging site", () => {
    expect(isDraftBranch("staging")).toBe(true);
  });

  it("never shows on the live site, nor on a build without a branch", () => {
    expect(isDraftBranch("main")).toBe(false);
    expect(isDraftBranch(undefined)).toBe(false);
    expect(isDraftBranch("")).toBe(false);
  });
});
