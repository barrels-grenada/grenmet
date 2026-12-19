// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installErrorIntake,
  MAX_AGE_MS,
  QUEUE_KEY,
  QUEUE_LIMIT,
} from "./client-error-intake";
import { reportError } from "./report-error";

const ENDPOINT =
  "https://api.example.test/api/v1/monitoring/public/client-errors";
const SECRET = "pairing-secret-4711";
const NOW = Date.parse("2026-11-30T12:00:00.000Z");

interface Sent {
  body: Record<string, unknown>;
  url: string;
}

const REPORT_ID_RULE = /^[A-Za-z0-9-]{8,64}$/u;
const FIRST_ROW_ID = /^row-1$/u;

let sent: Sent[];
let status: number;
let disposers: Array<() => void>;

function fakeFetch(answer: () => number | "offline") {
  return vi.fn((url: string, init: RequestInit) => {
    const outcome = answer();
    if (outcome === "offline") {
      throw new TypeError("Failed to fetch");
    }
    sent.push({
      url,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    return Promise.resolve(new Response(null, { status: outcome }));
  });
}

function install(
  options: Partial<Parameters<typeof installErrorIntake>[0]> = {}
) {
  const dispose = installErrorIntake({
    endpoint: ENDPOINT,
    app: "printix",
    flushDelayMs: 0,
    now: () => NOW,
    ...options,
  });
  disposers.push(dispose);
  return dispose;
}

/** Lets the coalescing timer and the send promises run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** The first request sent; fails the test clearly when none was sent. */
function first(): Sent {
  const [request] = sent;
  if (!request) {
    throw new Error("no report was sent");
  }
  return request;
}

function queued(): Record<string, unknown>[] {
  return JSON.parse(window.localStorage.getItem(QUEUE_KEY) ?? "[]");
}

beforeEach(() => {
  sent = [];
  status = 204;
  disposers = [];
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    fakeFetch(() => status)
  );
});

afterEach(() => {
  for (const dispose of disposers) {
    dispose();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("installErrorIntake: what is captured", () => {
  it("reports the class name of a pwa:error, never its message", async () => {
    install();

    reportError(new TypeError(`bad ${SECRET}`), "offline-sync");
    await settle();

    expect(sent).toHaveLength(1);
    expect(first().url).toBe(ENDPOINT);
    expect(first().body).toMatchObject({
      app: "printix",
      area: "offline-sync",
      error_class: "TypeError",
      count: 1,
    });
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  it("sends only the allowed fields and no message, stack or url", async () => {
    install({ release: "1.15.0" });

    reportError(new RangeError("x"), "pairing-storage");
    await settle();

    expect(Object.keys(first().body).sort()).toEqual(
      [
        "app",
        "area",
        "count",
        "error_class",
        "id",
        "occurred_at",
        "release",
      ].sort()
    );
    expect(first().body.release).toBe("1.15.0");
  });

  it("captures an uncaught script error by class name only", async () => {
    install();

    window.dispatchEvent(
      new ErrorEvent("error", { error: new SyntaxError(`token ${SECRET}`) })
    );
    await settle();

    expect(first().body).toMatchObject({
      area: "uncaught",
      error_class: "SyntaxError",
    });
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  it("captures an unhandled rejection by the reason's class name", async () => {
    install();

    const event = new Event("unhandledrejection");
    Object.assign(event, { reason: new DOMException(SECRET, "AbortError") });
    window.dispatchEvent(event);
    await settle();

    expect(first().body).toMatchObject({
      area: "unhandled",
      error_class: "AbortError",
    });
    expect(JSON.stringify(sent)).not.toContain(SECRET);
  });

  it("replaces an area or class name that breaks the rules with a neutral word", async () => {
    install();

    reportError(new Error("x"), "Scan Value 4711");
    await settle();

    expect(first().body).toMatchObject({ area: "other" });
  });

  it("sends nothing and attaches nothing when no endpoint is configured", async () => {
    const fetchMock = fakeFetch(() => 204);
    vi.stubGlobal("fetch", fetchMock);
    install({ endpoint: "" });

    reportError(new Error("x"), "offline-live");
    await settle();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops listening when disposed", async () => {
    const dispose = install();
    dispose();
    disposers.pop();

    reportError(new Error("x"), "offline-live");
    await settle();

    expect(sent).toEqual([]);
  });
});

describe("installErrorIntake: coalescing and sending", () => {
  it("coalesces repeats of one error into one report with a count", async () => {
    install({ flushDelayMs: 5000 });

    reportError(new TypeError("a"), "offline-check");
    reportError(new TypeError("b"), "offline-check");
    reportError(new TypeError("c"), "offline-check");
    expect(sent).toEqual([]);

    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 10_000 });
    expect(first().body).toMatchObject({ area: "offline-check", count: 3 });
  });

  it("keeps different errors apart", async () => {
    install();

    reportError(new TypeError("a"), "offline-check");
    reportError(new RangeError("a"), "offline-check");
    await settle();

    expect(sent.map((s) => s.body.error_class).sort()).toEqual([
      "RangeError",
      "TypeError",
    ]);
  });

  it("sends with keepalive and no credentials", async () => {
    const fetchMock = fakeFetch(() => 204);
    vi.stubGlobal("fetch", fetchMock);
    install();

    reportError(new Error("x"), "offline-live");
    await settle();

    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.keepalive).toBe(true);
    expect(init.credentials).toBe("omit");
    expect(init.method).toBe("POST");
  });

  it("never sends a count above the API limit", async () => {
    install({ flushDelayMs: 0 });

    for (let i = 0; i < QUEUE_LIMIT + 5; i++) {
      reportError(new TypeError("a"), "offline-sync");
    }
    await settle();

    const counts = sent.map((s) => s.body.count as number);
    expect(Math.max(...counts)).toBeLessThanOrEqual(QUEUE_LIMIT);
    expect(counts.reduce((total, count) => total + count, 0)).toBe(
      QUEUE_LIMIT + 5
    );
  });
});

describe("installErrorIntake: offline queue", () => {
  it("queues a report when the phone is offline and sends it once online", async () => {
    const fetchMock = fakeFetch(() => 204);
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    install();

    reportError(new TypeError("a"), "offline-storage");
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queued()).toHaveLength(1);

    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await settle();

    expect(sent).toHaveLength(1);
    expect(first().body).toMatchObject({ error_class: "TypeError" });
    expect(queued()).toEqual([]);
  });

  it("keeps a report whose send fails on the network", async () => {
    status = 0;
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => "offline")
    );
    install();

    reportError(new TypeError("a"), "offline-sync");
    await settle();

    expect(queued()).toHaveLength(1);
  });

  it("keeps a report the server could not take yet (503)", async () => {
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => 503)
    );
    install();
    reportError(new TypeError("a"), "offline-sync");
    await settle();
    expect(queued()).toHaveLength(1);
  });

  it("sends a report id the API accepts and reuses it on every retry", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => {
        calls += 1;
        return calls === 1 ? 202 : 204;
      })
    );
    vi.useFakeTimers();
    try {
      install();
      reportError(new TypeError("a"), "offline-sync");
      await vi.advanceTimersByTimeAsync(5);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }
    expect(sent).toHaveLength(2);
    const id = sent[0]?.body.id;
    expect(id).toMatch(REPORT_ID_RULE);
    expect(sent[1]?.body.id).toBe(id);
  });

  it("gives the part left behind by a send a new id", async () => {
    let release: (status: number) => void = () => undefined;
    let first = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        sent.push({
          url: "",
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
        });
        if (first) {
          first = false;
          return new Promise<Response>((resolve) => {
            release = (code) => resolve(new Response(null, { status: code }));
          });
        }
        return Promise.resolve(new Response(null, { status: 503 }));
      })
    );
    install();
    reportError(new TypeError("a"), "offline-sync");
    await settle();
    reportError(new TypeError("a"), "offline-sync");
    await settle();
    release(204);
    await settle();

    const left = queued();
    expect(left).toHaveLength(1);
    expect(left[0]?.id).not.toBe(sent[0]?.body.id);
  });

  it("keeps a report the server accepted but did not forward (202)", async () => {
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => 202)
    );
    install();
    reportError(new TypeError("a"), "offline-sync");
    await settle();
    expect(queued()).toHaveLength(1);
  });

  it("keeps a report when an older API answers 404", async () => {
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => 404)
    );
    install();
    reportError(new TypeError("a"), "offline-sync");
    await settle();
    expect(queued()).toHaveLength(1);
  });

  it("drops a report the server refuses (422)", async () => {
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => 422)
    );
    install();
    reportError(new RangeError("b"), "offline-sync");
    await settle();
    expect(queued()).toEqual([]);
  });

  it("drops a queued report older than 24 hours without sending it", async () => {
    const old = new Date(NOW - MAX_AGE_MS - 60_000).toISOString();
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([
        {
          id: "old-1",
          app: "printix",
          area: "offline-sync",
          error_class: "TypeError",
          occurred_at: old,
          count: 2,
        },
      ])
    );
    install();
    await settle();

    expect(sent).toEqual([]);
    expect(queued()).toEqual([]);
  });

  it("sends a queued report that is just inside 24 hours", async () => {
    const recent = new Date(NOW - MAX_AGE_MS + 60_000).toISOString();
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([
        {
          id: "recent-1",
          app: "printix",
          area: "offline-sync",
          error_class: "TypeError",
          occurred_at: recent,
          count: 1,
        },
      ])
    );
    install();
    await settle();

    expect(sent).toHaveLength(1);
    expect(first().body.occurred_at).toBe(recent);
  });

  it("bounds the queue: the oldest reports go first", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    install();

    for (let i = 0; i < QUEUE_LIMIT + 10; i++) {
      reportError(
        new Error("x"),
        `area-${String.fromCharCode(97 + (i % 26))}${i}`
      );
      await settle();
    }

    expect(queued().length).toBeLessThanOrEqual(QUEUE_LIMIT);
  });

  it("works without storage by keeping the queue in memory", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    install();

    reportError(new TypeError("a"), "offline-storage");
    await settle();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await settle();

    expect(sent).toHaveLength(1);
  });
});

describe("installErrorIntake: the stored queue", () => {
  const fresh = () => new Date(NOW - 60_000).toISOString();
  const validRow = (id: string, count: number) => ({
    id,
    app: "printix",
    area: "offline-sync",
    error_class: "TypeError",
    occurred_at: fresh(),
    count,
  });

  it("drops malformed rows and sends only the valid ones", async () => {
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([
        null,
        "text",
        { id: "no-fields" },
        { ...validRow("bad-count", 1), count: 0 },
        { ...validRow("bad-area", 1), area: "Scan Value 4711" },
        { ...validRow("bad-date", 1), occurred_at: "not a date" },
        validRow("good", 2),
      ])
    );

    install();
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.body.count).toBe(2);
    expect(JSON.stringify(sent)).not.toContain("4711");
  });

  it("fills a waiting row to the limit and keeps the remainder as a new row", async () => {
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([validRow("waiting", 45)])
    );
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    install();

    for (let i = 0; i < 10; i++) {
      reportError(new TypeError("a"), "offline-sync");
    }
    await settle();

    const rows = queued();
    expect(rows.map((row) => row.count)).toEqual([QUEUE_LIMIT, 5]);
    expect(rows.reduce((total, row) => total + (row.count as number), 0)).toBe(
      55
    );
  });

  it("subtracts only the sent count when a flush added occurrences meanwhile", async () => {
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([validRow("row-1", 1)])
    );
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        sent.push({
          url,
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
        });
        // While the send is in flight, three more occurrences join the same row.
        const rows = JSON.parse(
          window.localStorage.getItem(QUEUE_KEY) ?? "[]"
        ) as {
          id: string;
          count: number;
        }[];
        for (const row of rows) {
          if (row.id === "row-1" && sent.length === 1) row.count += 3;
        }
        window.localStorage.setItem(QUEUE_KEY, JSON.stringify(rows));
        // The remainder is then refused as busy, so it stays to be inspected.
        return Promise.resolve(
          new Response(null, { status: sent.length === 1 ? 204 : 503 })
        );
      })
    );

    install();
    await settle();

    expect(sent[0]?.body.count).toBe(1);
    expect(queued()).toEqual([
      expect.objectContaining({
        count: 3,
        id: expect.not.stringMatching(FIRST_ROW_ID),
      }),
    ]);
  });

  it("removes the row once the sent count is all that was there", async () => {
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([validRow("row-2", 2)])
    );

    install();
    await settle();

    expect(sent).toHaveLength(1);
    expect(queued()).toEqual([]);
  });
});

describe("installErrorIntake: retries without a browser event", () => {
  // These tests read the real clock (`now: () => Date.now()`), so the row must be
  // stamped from that clock too. A fixed date ages past MAX_AGE_MS and the row is
  // dropped as stale before any send, which is why these tests failed.
  const fresh = () => new Date(Date.now() - 60_000).toISOString();
  const row = (count: number) => ({
    id: "retry-row",
    app: "printix",
    area: "offline-sync",
    error_class: "TypeError",
    occurred_at: fresh(),
    count,
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries after a 429 once Retry-After has passed, with no further event", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([row(1)]));
    const calls: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        calls.push(Date.now());
        const status = calls.length === 1 ? 429 : 204;
        const headers = new Headers(
          status === 429 ? { "Retry-After": "2" } : {}
        );
        return Promise.resolve(new Response(null, { status, headers }));
      })
    );

    install({ now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    expect(queued()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    expect(queued()).toEqual([]);
  });

  it("backs off after a network failure while online, then recovers", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([row(1)]));
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        return Promise.resolve(new Response(null, { status: 204 }));
      })
    );

    install({ now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(attempts).toBe(2);
    expect(queued()).toEqual([]);
  });

  it("stops retrying once the queue is empty", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([row(1)]));
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 503 }))
    );
    vi.stubGlobal("fetch", fetchMock);

    install({ now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(0);
    window.localStorage.setItem(QUEUE_KEY, "[]");
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("installErrorIntake: memory fallback", () => {
  const brokenStorage = {
    getItem: () => null,
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: 0,
  };

  it("keeps the occurrences coalesced during a send that is still pending", async () => {
    const bodies: Record<string, unknown>[] = [];
    let release: (status: number) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        if (bodies.length > 1) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return new Promise<Response>((resolve) => {
          release = (status) => resolve(new Response(null, { status }));
        });
      })
    );
    install({ storage: brokenStorage as unknown as Storage });

    reportError(new TypeError("a"), "offline-sync");
    await settle();
    expect(bodies).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      reportError(new TypeError("a"), "offline-sync");
    }
    await settle();
    release(204);
    await settle();

    window.dispatchEvent(new Event("online"));
    await settle();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.count).toBe(3);
  });
});

describe("installErrorIntake: the wait after a refusal", () => {
  const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  const freshRow = (id: string, count = 1) => ({
    id,
    app: "printix",
    area: "offline-sync",
    error_class: "TypeError",
    occurred_at: new Date(T0 - 60_000).toISOString(),
    count,
  });
  type Reply = { status: number; retryAfter?: string } | "offline";

  /** Answers each request in turn; the last reply repeats. Records when each arrived. */
  function serve(...replies: Reply[]) {
    const calls: number[] = [];
    let index = 0;
    const fetchMock = vi.fn(() => {
      calls.push(Date.now());
      const reply: Reply = replies[Math.min(index, replies.length - 1)] ?? {
        status: 204,
      };
      index += 1;
      if (reply === "offline") {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      const headers = reply.retryAfter
        ? { "Retry-After": reply.retryAfter }
        : undefined;
      return Promise.resolve(
        new Response(null, { status: reply.status, headers })
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  const installClock = (
    overrides: Partial<Parameters<typeof installErrorIntake>[0]> = {}
  ) => install({ now: () => Date.now(), ...overrides });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("honours a Retry-After given as an HTTP date", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve(
      { status: 429, retryAfter: new Date(T0 + 5000).toUTCString() },
      { status: 204 }
    );

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(4999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  it("doubles the wait from 30 s to 60 s and caps it at 10 min", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve({ status: 503 });

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    const gaps = [30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000];
    let expected = 1;
    for (const gap of gaps) {
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(calls).toHaveLength(expected);
      await vi.advanceTimersByTimeAsync(1);
      expected += 1;
      expect(calls).toHaveLength(expected);
    }
  });

  it("starts the backoff again after a success", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve(
      { status: 503 },
      { status: 503 },
      { status: 204 },
      { status: 503 }
    );

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(3);

    reportError(new TypeError("later"), "offline-sync");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(5);
  });

  it("clears the retry timer on dispose", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve({ status: 503 });

    const dispose = installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    dispose();
    disposers.pop();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toHaveLength(1);
  });

  it("does not post a new error before the wait ends", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve({ status: 503, retryAfter: "30" }, { status: 204 });

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(5000);
    reportError(new TypeError("y"), "offline-sync");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(24_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it("floors a Retry-After of 0 so the retries do not spin", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve({ status: 429, retryAfter: "0" }, { status: 204 });

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  it("honours a Retry-After longer than 10 minutes", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve({ status: 429, retryAfter: "1800" }, { status: 204 });

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_799_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
  });

  it("retries after a 202 with the backoff", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    const calls = serve({ status: 202 }, { status: 204 });

    installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(2);
  });

  it("starts a new row instead of merging into one near its expiry", async () => {
    const nearExpiry = new Date(T0 - MAX_AGE_MS + 30 * 60_000).toISOString();
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([{ ...freshRow("old"), occurred_at: nearExpiry }])
    );
    serve({ status: 503 });

    installClock({ flushDelayMs: 0 });
    reportError(new TypeError("a"), "offline-sync");
    await vi.advanceTimersByTimeAsync(0);

    const rows = JSON.parse(window.localStorage.getItem(QUEUE_KEY) ?? "[]") as {
      id: string;
      count: number;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.count)).toEqual([1, 1]);
  });

  it("schedules no retry for a send that was in flight when disposed", async () => {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify([freshRow("a")]));
    let answer: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const dispose = installClock();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    dispose();
    disposers.pop();
    answer(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("installErrorIntake: a stalled connection", () => {
  it("gives up after 15 s and retries with the backoff", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0));
    window.localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify([
        {
          id: "stall",
          app: "printix",
          area: "offline-sync",
          error_class: "TypeError",
          occurred_at: new Date(Date.now() - 60_000).toISOString(),
          count: 1,
        },
      ])
    );
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        attempts += 1;
        if (attempts > 1) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        });
      })
    );

    install({ now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
    expect(queued()).toEqual([]);
    vi.useRealTimers();
  });
});
