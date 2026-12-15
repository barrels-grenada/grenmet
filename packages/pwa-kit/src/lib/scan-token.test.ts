import { describe, expect, it } from "vitest";
import {
  createTokenVerifier,
  type ScanTokenFormat,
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
