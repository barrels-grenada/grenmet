import { describe, expect, it } from "vitest";
import { STAGING_ROBOTS_TAG, withStagingHeaders } from "./staging-headers";

describe("withStagingHeaders", () => {
  it("marks the response noindex and keeps status, body and headers", async () => {
    const res = withStagingHeaders(
      new Response("hello", {
        status: 201,
        headers: { "Content-Type": "text/plain" },
      })
    );
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("hello");
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("x-robots-tag")).toBe(STAGING_ROBOTS_TAG);
    expect(STAGING_ROBOTS_TAG).toBe("noindex, nofollow");
  });

  it("does not ask for credentials", () => {
    const res = withStagingHeaders(new Response("x"));
    expect(res.headers.get("www-authenticate")).toBeNull();
  });
});
