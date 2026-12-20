import { describe, expect, it } from "vitest";
import type { ScanTokenFormat } from "./scan-token";
import {
  createTokenVerifier,
  MIN_TAG_BYTES,
  signScanToken,
} from "./scan-token";

const format: ScanTokenFormat = {
  prefix: "BT1",
  purpose: "events-ticket",
  tagBytes: 12,
};
const key = new TextEncoder().encode("scan-test-signing-key-0001");

describe("scan token verification", () => {
  it("accepts a token signed with the key and returns its code", async () => {
    const token = await signScanToken(format, key, "ABCDEFGHJK");
    const verify = createTokenVerifier(format, key);
    expect(await verify(token)).toEqual({ ok: true, code: "ABCDEFGHJK" });
  });

  it("refuses a changed code, a changed tag and another key", async () => {
    const token = await signScanToken(format, key, "ABCDEFGHJK");
    const verify = createTokenVerifier(format, key);
    const [prefix, , tag] = token.split(".");
    expect(await verify(`${prefix}.ABCDEFGHJM.${tag}`)).toEqual({
      ok: false,
      reason: "bad-tag",
    });
    expect(await verify(`${token.slice(0, -2)}AA`)).toEqual({
      ok: false,
      reason: "bad-tag",
    });
    const other = createTokenVerifier(
      format,
      new TextEncoder().encode("scan-other-signing-key-0002")
    );
    expect(await other(token)).toEqual({ ok: false, reason: "bad-tag" });
  });

  it("refuses another purpose, a wrong prefix and malformed values", async () => {
    const token = await signScanToken(
      { ...format, purpose: "other" },
      key,
      "ABCDEFGHJK"
    );
    const verify = createTokenVerifier(format, key);
    expect(await verify(token)).toEqual({ ok: false, reason: "bad-tag" });
    expect(await verify("XX9.ABCDEFGHJK.abc")).toEqual({
      ok: false,
      reason: "not-a-token",
    });
    expect(await verify("BT1.ABCDEFGHJK")).toEqual({
      ok: false,
      reason: "not-a-token",
    });
    expect(await verify("")).toEqual({ ok: false, reason: "not-a-token" });
  });

  it("makes no network call", async () => {
    const calls: unknown[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = ((...args: unknown[]) => {
      calls.push(args);
      return Promise.reject(new Error("no network"));
    }) as typeof fetch;
    try {
      const token = await signScanToken(format, key, "ABCDEFGHJK");
      await createTokenVerifier(format, key)(token);
    } finally {
      globalThis.fetch = real;
    }
    expect(calls).toHaveLength(0);
  });
});

describe("tag length floor", () => {
  it("refuses a tag shorter than the server allows", async () => {
    const short = { ...format, tagBytes: MIN_TAG_BYTES - 1 };
    expect(() => createTokenVerifier(short, key)).toThrow(RangeError);
    await expect(signScanToken(short, key, "ABCDEFGHJK")).rejects.toThrow(
      RangeError
    );
    expect(() => createTokenVerifier({ ...format, tagBytes: 33 }, key)).toThrow(
      RangeError
    );
    expect(() =>
      createTokenVerifier({ ...format, tagBytes: 8.5 }, key)
    ).toThrow(RangeError);
    expect(() =>
      createTokenVerifier({ ...format, tagBytes: MIN_TAG_BYTES }, key)
    ).not.toThrow();
  });
});

describe("known answer from the API", () => {
  // Made once in apps/api/fastapi with the call src/events/tickets.py makes:
  // signed_token.tag(key, b"events-ticket:ABCDEFGHJK", length=12), where
  // key is b"scan-test-signing-key-0001".
  const apiToken = "BT1.ABCDEFGHJK.ntouIF-i228Yx_iS";

  it("signs the same token the Python code makes", async () => {
    expect(await signScanToken(format, key, "ABCDEFGHJK")).toBe(apiToken);
  });

  it("verifies a token made by the Python code", async () => {
    expect(await createTokenVerifier(format, key)(apiToken)).toEqual({
      ok: true,
      code: "ABCDEFGHJK",
    });
  });
});
