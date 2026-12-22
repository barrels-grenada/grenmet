import { describe, expect, it } from "vitest";
import {
  limitRequestBody,
  RequestBodyLimitError,
  withRequestBodyLimit,
} from "./request-body-limit";

const CAP = 100;
const URL_ = "https://app.example.test/x";

function chunkedRequest(chunkSizes: number[], onCancel?: () => void) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      onCancel?.();
    },
    pull(controller) {
      const size = chunkSizes[sent];
      sent += 1;
      if (size === undefined) controller.close();
      else controller.enqueue(new Uint8Array(size).fill(97));
    },
  });
  const request = new Request(URL_, {
    body,
    duplex: "half",
    method: "POST",
  } as RequestInit);
  return { request, sent: () => sent };
}

const echoLength = async (request: Request) =>
  new Response(String((await request.arrayBuffer()).byteLength));
const wrapped = withRequestBodyLimit(echoLength, CAP);

describe("withRequestBodyLimit", () => {
  it("answers 413 for a declared length over the cap without reading", async () => {
    let called = false;
    const handler = withRequestBodyLimit(() => {
      called = true;
      return new Response("no");
    }, CAP);
    const request = new Request(URL_, {
      body: "a".repeat(CAP + 1),
      headers: { "content-length": String(CAP + 1) },
      method: "POST",
    });
    const response = await handler(request, {}, {});
    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(called).toBe(false);
  });

  it("passes a declared length under the cap", async () => {
    const request = new Request(URL_, { body: "a".repeat(50), method: "POST" });
    const response = await wrapped(request, {}, {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("50");
  });

  it("answers 413 for a chunked body over the cap and stops the source", async () => {
    let cancelled = false;
    const { request, sent } = chunkedRequest(
      Array.from({ length: 50 }, () => 30),
      () => {
        cancelled = true;
      }
    );
    const response = await wrapped(request, {}, {});
    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sent()).toBeLessThan(50);
  });

  it("passes a chunked body under the cap", async () => {
    const { request } = chunkedRequest([30, 30]);
    const response = await wrapped(request, {}, {});
    expect(await response.text()).toBe("60");
  });

  it("passes a body of exactly the cap, declared and chunked", async () => {
    const declared = new Request(URL_, {
      body: "a".repeat(CAP),
      method: "POST",
    });
    expect(await (await wrapped(declared, {}, {})).text()).toBe(String(CAP));
    const { request } = chunkedRequest([60, 40]);
    expect(await (await wrapped(request, {}, {})).text()).toBe(String(CAP));
  });

  it("leaves GET and bodyless requests untouched", () => {
    const get = new Request(URL_);
    expect(limitRequestBody(get, CAP)).toEqual({ request: get });
    const post = new Request(URL_, { method: "POST" });
    expect(limitRequestBody(post, CAP)).toEqual({ request: post });
  });

  it("rethrows an unrelated error as itself", async () => {
    const boom = new Error("boom");
    const handler = withRequestBodyLimit(() => {
      throw boom;
    }, CAP);
    const request = new Request(URL_, { body: "a", method: "POST" });
    await expect(handler(request, {}, {})).rejects.toBe(boom);
  });

  it("turns a wrapped limit error into 413", async () => {
    const handler = withRequestBodyLimit(() => {
      throw new Error("read failed", { cause: new RequestBodyLimitError(1) });
    }, CAP);
    const request = new Request(URL_, { body: "a", method: "POST" });
    expect((await handler(request, {}, {})).status).toBe(413);
  });
});
