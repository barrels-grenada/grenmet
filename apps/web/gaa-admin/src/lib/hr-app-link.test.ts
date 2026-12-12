import { describe, expect, it } from "vitest";
import { hrAppHref } from "./hr-app-link";

describe("hrAppHref", () => {
  it("is undefined when the host is not configured", () => {
    expect(hrAppHref(undefined)).toBeUndefined();
    expect(hrAppHref("")).toBeUndefined();
  });

  it("returns a normalised web address", () => {
    expect(hrAppHref("https://hr.barrels.gd")).toBe("https://hr.barrels.gd/");
  });

  it("refuses anything that is not http or https", () => {
    expect(hrAppHref("javascript:alert(1)")).toBeUndefined();
    expect(hrAppHref("not a url")).toBeUndefined();
  });
});
