import { describe, expect, it } from "vitest";
import { safeEqual, stagingGate } from "./staging-gate";

const CREDENTIAL = "probe:staging-test-pass-01";

function basic(value: string): Request {
  return new Request("https://gmsdash.staging.barrels.gd/_next/static/a.js", {
    headers: { authorization: `Basic ${btoa(value)}` },
  });
}

describe("stagingGate", () => {
  it("challenges a request with no credentials", async () => {
    const res = await stagingGate(
      new Request("https://gmsdash.staging.barrels.gd/"),
      CREDENTIAL
    );
    expect(res?.status).toBe(401);
    expect(res?.headers.get("www-authenticate")).toBe(
      'Basic realm="GrenMet staging"'
    );
    expect(res?.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("refuses a wrong password and a malformed header", async () => {
    expect((await stagingGate(basic("probe:nope"), CREDENTIAL))?.status).toBe(
      401
    );
    const bad = new Request("https://x.test/", {
      headers: { authorization: "Basic !!!not-base64" },
    });
    expect((await stagingGate(bad, CREDENTIAL))?.status).toBe(401);
  });

  it("lets the right credential through", async () => {
    expect(await stagingGate(basic(CREDENTIAL), CREDENTIAL)).toBeNull();
  });

  it("fails closed when the secret is not set", async () => {
    for (const unset of [undefined, "", "nocolon"]) {
      const res = await stagingGate(basic(CREDENTIAL), unset);
      expect(res?.status).toBe(503);
    }
  });
});

describe("safeEqual", () => {
  it("compares by value", async () => {
    expect(await safeEqual("a:b", "a:b")).toBe(true);
    expect(await safeEqual("a:b", "a:c")).toBe(false);
    expect(await safeEqual("a:b", "a:bb")).toBe(false);
  });
});
