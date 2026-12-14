import { configureApiClient } from "@barrelsgd/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadScanList } from "@/organiser/analytics-api";
import {
  DOWNLOAD_CEILING_MS,
  DOWNLOAD_HEADERS_MS,
  DOWNLOAD_IDLE_MS,
} from "@/organiser/download-transport";
import { problemMessage, problemOf } from "@/organiser/errors";
import type { OrganiserSession } from "@/organiser/session";
import { ORIGIN } from "@/test/organiser-fetch";

const HEADER = "time,gate,printed_number,outcome,entry,offline\r\n";
const ROW = "2026-12-26T19:01:00-04:00,Main gate,205,admitted,scanned,no\r\n";
const END = "# end,2 rows\r\n";

const session = {
  call: <T>(run: () => Promise<T>) => run(),
} as unknown as OrganiserSession;

const encoder = new TextEncoder();

/** A response whose body the test feeds piece by piece. */
function streamedResponse(signal: AbortSignal) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      signal.addEventListener("abort", () => c.error(signal.reason));
    },
  });
  return {
    response: new Response(body, {
      status: 200,
      headers: { "content-type": "text/csv" },
    }),
    send: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

function stubStream() {
  let feed: ReturnType<typeof streamedResponse> | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => {
      feed = streamedResponse(request.signal);
      return Promise.resolve(feed.response);
    })
  );
  return () => feed as NonNullable<typeof feed>;
}

beforeEach(() => {
  vi.useFakeTimers();
  configureApiClient({ baseURL: ORIGIN, getHeaders: () => ({}) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the scan list download timeout", () => {
  it("keeps a slow download going while bytes still arrive, past the old 60 s", async () => {
    const feed = stubStream();
    const done = downloadScanList(session, "org-1", "event-1");
    await vi.advanceTimersByTimeAsync(0);
    feed().send(HEADER);
    // Ten pieces, 20 s apart: 200 s in all, every gap under the idle limit.
    for (let piece = 0; piece < 10; piece += 1) {
      await vi.advanceTimersByTimeAsync(20_000);
      feed().send(ROW);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    feed().send("# end,10 rows\r\n");
    feed().end();
    const outcome = await done;
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.value.startsWith(HEADER + ROW)).toBe(true);
  });

  it("waits for slow headers (70 s), then a steady body succeeds", async () => {
    let feed: ReturnType<typeof streamedResponse> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (request: Request) =>
          new Promise<Response>((resolve) => {
            setTimeout(() => {
              feed = streamedResponse(request.signal);
              resolve(feed.response);
            }, 70_000);
          })
      )
    );
    const done = downloadScanList(session, "org-1", "event-1");
    await vi.advanceTimersByTimeAsync(70_000);
    feed?.send(HEADER);
    await vi.advanceTimersByTimeAsync(10_000);
    feed?.send(ROW + ROW + END);
    feed?.end();
    expect(await done).toEqual({ ok: true, value: HEADER + ROW + ROW });
  });

  it("gives up when no headers arrive by the header limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (request: Request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener("abort", () =>
              reject(request.signal.reason)
            );
          })
      )
    );
    const done = downloadScanList(session, "org-1", "event-1");
    await vi.advanceTimersByTimeAsync(DOWNLOAD_HEADERS_MS - 1000);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await done).toEqual({
      ok: false,
      problem: { kind: "download-too-slow" },
    });
  });

  it("stops a stalled download with its own message, not No signal", async () => {
    const feed = stubStream();
    const done = downloadScanList(session, "org-1", "event-1");
    await vi.advanceTimersByTimeAsync(0);
    feed().send(HEADER + ROW);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_IDLE_MS + 1);
    const outcome = await done;
    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "download-too-slow" },
    });
    expect(problemMessage({ kind: "download-too-slow" })).toBe(
      "The scan list is taking too long. Try again on a faster connection."
    );
  });

  it("stops at the ceiling even if bytes keep trickling in", async () => {
    const feed = stubStream();
    const done = downloadScanList(session, "org-1", "event-1");
    await vi.advanceTimersByTimeAsync(0);
    let elapsed = 0;
    while (elapsed < DOWNLOAD_CEILING_MS) {
      feed().send("x");
      await vi.advanceTimersByTimeAsync(10_000);
      elapsed += 10_000;
    }
    expect(await done).toEqual({
      ok: false,
      problem: { kind: "download-too-slow" },
    });
    expect(DOWNLOAD_CEILING_MS).toBeLessThanOrEqual(600_000);
  });

  it("still says No signal when the connection itself fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch")))
    );
    const outcome = await downloadScanList(session, "org-1", "event-1");
    expect(outcome).toEqual({ ok: false, problem: { kind: "no-signal" } });
  });

  it("saves a whole list that arrives at once", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(HEADER + ROW + ROW + END, {
            status: 200,
            headers: { "content-type": "text/csv" },
          })
        )
      )
    );
    const outcome = await downloadScanList(session, "org-1", "event-1");
    expect(outcome).toEqual({ ok: true, value: HEADER + ROW + ROW });
  });

  it("maps a refused download like the default transport: 429 and 500", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ detail: "Slow down" }), {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "12",
            },
          })
        )
      )
    );
    expect(await downloadScanList(session, "org-1", "event-1")).toEqual({
      ok: false,
      problem: { kind: "rate-limited", retryAfterSeconds: 12 },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ detail: "boom" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          })
        )
      )
    );
    expect(await downloadScanList(session, "org-1", "event-1")).toEqual({
      ok: false,
      problem: { kind: "failed" },
    });
  });

  it("maps the timeout error by name", () => {
    const error = new Error("x");
    error.name = "DownloadTimeoutError";
    expect(problemOf(error)).toEqual({ kind: "download-too-slow" });
  });
});
