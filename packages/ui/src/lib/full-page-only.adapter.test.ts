// @vitest-environment node
import { AsyncLocalStorage } from "node:async_hooks";
import { beforeAll, describe, expect, it } from "vitest";
import { fullPageOnlyResponse, isClientFetch } from "./full-page-only";

/**
 * Next's own proxy adapter removes the router's `RSC` header and `_rsc`
 * parameter before a proxy sees the request, so a hand-made request cannot
 * show what a proxy gets (#2348). These requests go through the adapter.
 */

type Adapter = typeof import("next/dist/server/web/adapter").adapter;

let adapter: Adapter;

beforeAll(async () => {
  // Next expects its server runtime to have set this global.
  Object.assign(globalThis, { AsyncLocalStorage });
  ({ adapter } = await import("next/dist/server/web/adapter"));
});

async function throughNext(headers: Record<string, string>, path = "/signin") {
  const seen = { rsc: true, search: "?", clientFetch: false };
  const { response } = await adapter({
    handler: (request) => {
      seen.rsc = request.headers.has("rsc");
      seen.search = new URL(request.url).search;
      seen.clientFetch = isClientFetch(request);
      return Promise.resolve(
        seen.clientFetch ? fullPageOnlyResponse() : new Response("document")
      );
    },
    page: "/middleware",
    request: {
      headers,
      method: "GET",
      nextConfig: {},
      signal: new AbortController().signal,
      url: `http://localhost:3000${path}`,
    },
  });
  return { response, seen };
}

// This imports a private Next module. If it fails after a Next upgrade, check
// again what Next strips before a proxy runs; do not delete the test.
describe("isClientFetch behind Next's proxy adapter", () => {
  it("still knows a router fetch after Next strips its RSC markers", async () => {
    const { response, seen } = await throughNext(
      {
        rsc: "1",
        "next-router-prefetch": "1",
        "sec-fetch-dest": "empty",
      },
      "/signin?_rsc=abc12"
    );
    expect(seen).toEqual({ rsc: false, search: "", clientFetch: true });
    expect(response.status).toBe(204);
  });

  it("leaves a browser navigation alone", async () => {
    const { seen } = await throughNext({ "sec-fetch-dest": "document" });
    expect(seen.clientFetch).toBe(false);
  });
});
