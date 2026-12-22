// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_JSON_BYTES,
  readJsonBody,
  rejectCrossOrigin,
} from "./read-json-body";

const URL_ = "https://gms.example.test/api/x";

function jsonRequest(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request(URL_, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("readJsonBody", () => {
  it("returns the parsed body", async () => {
    const result = await readJsonBody(jsonRequest('{"a":1}'));
    expect(result).toEqual({ ok: true, body: { a: 1 } });
  });

  it("accepts a charset parameter on the content type", async () => {
    const result = await readJsonBody(
      jsonRequest('{"a":1}', {
        "content-type": "application/json; charset=utf-8",
      })
    );
    expect(result.ok).toBe(true);
  });

  it("returns null for malformed JSON so the handler's validation answers", async () => {
    expect(await readJsonBody(jsonRequest("{nope"))).toEqual({
      ok: true,
      body: null,
    });
  });

  it("refuses a content type that is not JSON with 415", async () => {
    const result = await readJsonBody(
      jsonRequest("a=1", { "content-type": "text/plain" })
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.response.status).toBe(415);
  });

  it("refuses a missing content type with 415", async () => {
    const result = await readJsonBody(
      new Request(URL_, { method: "POST", body: "{}" })
    );
    // A string body defaults to text/plain, which is not JSON.
    expect(!result.ok && result.response.status).toBe(415);
  });

  it("refuses a declared length over the cap with 413", async () => {
    const result = await readJsonBody(
      jsonRequest("{}", {
        "content-length": String(DEFAULT_MAX_JSON_BYTES + 1),
      })
    );
    expect(!result.ok && result.response.status).toBe(413);
  });

  it("stops reading a streamed body once it passes the cap", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(120));
        if (pulled > 1000) controller.close();
      },
    });
    const request = new Request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const result = await readJsonBody(request, 4096);
    expect(!result.ok && result.response.status).toBe(413);
    expect(pulled).toBeLessThan(20);
  });
});

describe("rejectCrossOrigin", () => {
  it("lets the site's own origin through", () => {
    const request = jsonRequest("{}", { origin: "http://localhost:3000" });
    expect(rejectCrossOrigin(request)).toBeNull();
  });

  it("refuses another origin with 403", () => {
    const request = jsonRequest("{}", { origin: "https://evil.example.test" });
    expect(rejectCrossOrigin(request)?.status).toBe(403);
  });

  it("refuses a missing Origin with 403", () => {
    expect(rejectCrossOrigin(jsonRequest("{}"))?.status).toBe(403);
  });
});
