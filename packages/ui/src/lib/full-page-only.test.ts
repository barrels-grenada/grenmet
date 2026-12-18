import { describe, expect, it } from "vitest";
import { fullPageOnlyResponse, isClientFetch } from "./full-page-only";

describe("isClientFetch", () => {
  it("is true for the RSC header and for the _rsc parameter", () => {
    expect(
      isClientFetch({
        headers: new Headers({ rsc: "1" }),
        url: "https://x.test/me",
      })
    ).toBe(true);
    expect(
      isClientFetch({ headers: new Headers(), url: "https://x.test/me?_rsc=a" })
    ).toBe(true);
  });

  it("is false for a browser navigation", () => {
    expect(
      isClientFetch({ headers: new Headers(), url: "https://x.test/me" })
    ).toBe(false);
  });
});

describe("fullPageOnlyResponse", () => {
  it("is an uncached plain-text 200, never a redirect or an RSC payload", async () => {
    const response = fullPageOnlyResponse();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).not.toBe("");
  });
});
