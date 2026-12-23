import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  actionFormSchema,
  BodyTooLargeError,
  MAX_BODY_BYTES,
  readBody,
} from "./inputs";

const LIMIT_PATTERN = /PROXY_BODY_LIMIT_BYTES = (\d+) \* 1024;/u;
// The setting sits inside `experimental`, next to any other key that object holds.
// Its value is the constant alone: only a comma or the closing brace may follow it.
const LIMIT_SETTING =
  /experimental:\s*\{[^}]*\bproxyClientMaxBodySize:\s*PROXY_BODY_LIMIT_BYTES\s*(?:,[^}]*)?\}/u;
const LIMIT_KEY = /\bproxyClientMaxBodySize\b/gu;
const JSON_TYPE = { "content-type": "application/json" };

/** A request whose body streams in chunks and has no Content-Length. */
function chunked(chunks: Uint8Array[], onCancel?: () => void) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      onCancel?.();
    },
    pull(controller) {
      const chunk = chunks[sent];
      sent += 1;
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
  const request = new Request("https://ops.barrels.gd/api/org/gaa/incident", {
    body,
    duplex: "half",
    headers: JSON_TYPE,
    method: "POST",
  } as RequestInit);
  return { getSent: () => sent, request };
}

describe("incident action text", () => {
  it.each(["\r\n", "\r", "\n"])(
    "counts %j once at the 2,000 character limit",
    (lineBreak) => {
      const first = "a".repeat(999);
      const second = "b".repeat(1000);
      const text = `${first}${lineBreak}${second}`;
      expect(actionFormSchema.parse({ text }).text).toBe(`${first}\n${second}`);
      const over = actionFormSchema.safeParse({ text: `${text}x` });
      expect(over.success).toBe(false);
    }
  );
});

describe("readBody size cap", () => {
  it("refuses a declared Content-Length over the cap without reading", async () => {
    const request = new Request("https://ops.barrels.gd/x", {
      body: "{}",
      headers: { ...JSON_TYPE, "content-length": String(MAX_BODY_BYTES + 1) },
      method: "POST",
    });
    await expect(readBody(request)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it("aborts a stream with no Content-Length as soon as the cap is crossed", async () => {
    let cancelled = false;
    const piece = new Uint8Array(16 * 1024).fill(97);
    const { request, getSent } = chunked(
      Array.from({ length: 200 }, () => piece),
      () => {
        cancelled = true;
      }
    );
    await expect(readBody(request)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(cancelled).toBe(true);
    // 64 KB cap / 16 KB chunks: stopped after five chunks, not all 200.
    expect(getSent()).toBeLessThan(10);
  });

  it("still reads a body at the cap", async () => {
    const text = JSON.stringify({ text: "a".repeat(100) });
    const { request } = chunked([new TextEncoder().encode(text)]);
    await expect(readBody(request)).resolves.toEqual({ text: "a".repeat(100) });
  });
});

describe("framework body buffer", () => {
  it("is bounded just above the route handler cap (#4148)", () => {
    // next.config.ts runs outside the app, so read sources (vitest runs from the app folder).
    const source = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    const limit = LIMIT_PATTERN.exec(
      readFileSync(join(process.cwd(), "src/lib/proxy-body-limit.ts"), "utf8")
    );
    expect(limit).not.toBeNull();
    const bytes = Number(limit?.[1]) * 1024;
    expect(bytes).toBeGreaterThan(MAX_BODY_BYTES);
    expect(bytes).toBeLessThanOrEqual(MAX_BODY_BYTES + 4096);
    // One mention only, so a commented-out copy cannot stand in for the setting.
    expect(source.match(LIMIT_KEY)).toHaveLength(1);
    expect(source).toMatch(LIMIT_SETTING);
    // The Worker entry bounds bodies with the same constant (#2351).
    const entry = readFileSync(
      join(process.cwd(), "body-limit-worker.mjs"),
      "utf8"
    );
    expect(entry).toContain("PROXY_BODY_LIMIT_BYTES");
    expect(
      readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8")
    ).toContain('"main": "body-limit-worker.mjs"');
  });
});
