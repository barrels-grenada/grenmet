import { describe, expect, it } from "vitest";
import type { CacheBucket, CacheObject, Env } from "./index";
import { handle, MAX_ARTIFACT_BYTES, safeEqual } from "./index";

const READ = "turbo-read-test-token-01";
const WRITE = "turbo-write-test-token-01";
const HASH = "0123456789abcdef";
const BASE = "https://cache.example/v8/artifacts";

function memoryBucket(): CacheBucket & { keys: () => string[] } {
  const store = new Map<
    string,
    { data: ArrayBuffer; customMetadata?: Record<string, string> }
  >();
  const info = (key: string) => {
    const entry = store.get(key);
    return entry
      ? { size: entry.data.byteLength, customMetadata: entry.customMetadata }
      : null;
  };
  return {
    keys: () => [...store.keys()],
    head: (key) => Promise.resolve(info(key)),
    get: (key) => {
      const entry = store.get(key);
      if (!entry) {
        return Promise.resolve(null);
      }
      return Promise.resolve({
        ...info(key),
        size: entry.data.byteLength,
        body: new Response(entry.data).body,
      } as CacheObject);
    },
    put: async (key, value, options) => {
      const data =
        value instanceof ArrayBuffer
          ? value
          : await new Response(value).arrayBuffer();
      store.set(key, { data, customMetadata: options?.customMetadata });
    },
  };
}

function setup() {
  const bucket = memoryBucket();
  const env: Env = { CACHE: bucket, READ_TOKEN: READ, WRITE_TOKEN: WRITE };
  const call = (
    path: string,
    init: RequestInit & { token?: string | null } = {}
  ) => {
    const { token = WRITE, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return handle(new Request(`${BASE}${path}`, { ...rest, headers }), env);
  };
  return { bucket, env, call };
}

describe("authentication", () => {
  it("rejects a missing or wrong token with 401", async () => {
    const { call } = setup();
    expect((await call(`/${HASH}?slug=t`, { token: null })).status).toBe(401);
    expect((await call(`/${HASH}?slug=t`, { token: "nope" })).status).toBe(401);
    expect((await call("/status", { token: null })).status).toBe(401);
  });

  it("never matches a token that is not configured", async () => {
    const bucket = memoryBucket();
    const env: Env = { CACHE: bucket };
    const request = new Request(`${BASE}/${HASH}?slug=t`, {
      headers: { Authorization: "Bearer " },
    });
    expect((await handle(request, env)).status).toBe(401);
  });

  it("compares secrets by value", async () => {
    expect(await safeEqual("abc", "abc")).toBe(true);
    expect(await safeEqual("abc", "abd")).toBe(false);
    expect(await safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("artifacts", () => {
  it("stores with the write token and reads with either token", async () => {
    const { call, bucket } = setup();
    const put = await call(`/${HASH}?slug=team-a`, {
      method: "PUT",
      body: "payload",
      headers: { "Content-Length": "7", "x-artifact-tag": "signed-tag" },
    });
    expect(put.status).toBe(202);
    expect(bucket.keys()).toEqual([`team-a/${HASH}`]);

    for (const token of [READ, WRITE]) {
      const get = await call(`/${HASH}?slug=team-a`, { token });
      expect(get.status).toBe(200);
      expect(await get.text()).toBe("payload");
      expect(get.headers.get("x-artifact-tag")).toBe("signed-tag");
    }
    const head = await call(`/${HASH}?slug=team-a`, {
      method: "HEAD",
      token: READ,
    });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Length")).toBe("7");
  });

  it("refuses a write with the read token and stores nothing", async () => {
    const { call, bucket } = setup();
    const put = await call(`/${HASH}?slug=t`, {
      method: "PUT",
      body: "x",
      headers: { "Content-Length": "1" },
      token: READ,
    });
    expect(put.status).toBe(403);
    expect(bucket.keys()).toEqual([]);
  });

  it("keeps teams apart", async () => {
    const { call } = setup();
    await call(`/${HASH}?teamId=team_a`, {
      method: "PUT",
      body: "x",
      headers: { "Content-Length": "1" },
    });
    expect((await call(`/${HASH}?teamId=team_b`)).status).toBe(404);
    expect(
      (await call(`/${HASH}?teamId=team_b`, { method: "HEAD" })).status
    ).toBe(404);
  });

  it("requires a valid scope and hash", async () => {
    const { call } = setup();
    expect((await call(`/${HASH}`)).status).toBe(400);
    expect((await call(`/${HASH}?slug=..%2Fx`)).status).toBe(400);
    expect((await call("/not-a-hash?slug=t")).status).toBe(404);
  });

  it("rejects an oversized or unsized body", async () => {
    const { call, bucket } = setup();
    const big = await call(`/${HASH}?slug=t`, {
      method: "PUT",
      body: "x",
      headers: { "Content-Length": String(MAX_ARTIFACT_BYTES + 1) },
    });
    expect(big.status).toBe(413);
    const unsized = await call(`/${HASH}?slug=t`, {
      method: "PUT",
      body: "x",
      headers: { "Content-Length": "abc" },
    });
    expect(unsized.status).toBe(411);
    expect(bucket.keys()).toEqual([]);
  });

  it("rejects other methods", async () => {
    const { call } = setup();
    expect((await call(`/${HASH}?slug=t`, { method: "DELETE" })).status).toBe(
      405
    );
  });
});

describe("status and events", () => {
  it("reports enabled and swallows events", async () => {
    const { call } = setup();
    const status = await call("/status", { token: READ });
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ status: "enabled" });
    const events = await call("/events", {
      method: "POST",
      body: "[]",
      token: READ,
    });
    expect(events.status).toBe(200);
  });
});
