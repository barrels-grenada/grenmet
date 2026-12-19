// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { problemMessage } from "@/organiser/errors";
import {
  buildScanExport,
  EXPORT_WAIT_MS,
  elapsedWords,
  exportProgressText,
  LARGE_EVENT_TICKETS,
  usesBackgroundExport,
} from "@/organiser/scan-export";
import { OrganiserSession, parseLogin } from "@/organiser/session";
import { ANALYTICS } from "@/test/fixtures";
import type { Handler } from "@/test/organiser-fetch";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/organiser-fetch";

const ORGANISATION = "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d";
const EVENT_ID = ANALYTICS.event.id;
const EXPORT_ID = "5d6e7f80-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const BASE = `/api/v1/ticketing/org/events/${EVENT_ID}/scans/exports`;
const START = `POST ${BASE}`;
const READ = `GET ${BASE}/${EXPORT_ID}`;
const LINK = "https://files.example.test/scans.csv?signature=abc";

type Status = "queued" | "building" | "ready" | "failed" | "expired";

function view(
  status: Status,
  overrides: Partial<{
    failure: "incomplete" | "storage" | "interrupted" | "unexpected" | null;
    download_url: string | null;
  }> = {}
) {
  const ready = status === "ready";
  const link = "download_url" in overrides ? overrides.download_url : LINK;
  return {
    id: EXPORT_ID,
    event_id: EVENT_ID,
    status,
    failure: overrides.failure ?? null,
    requested_at: "2026-12-26T19:00:00Z",
    row_count: ready ? 6000 : null,
    expires_at: ready ? "2026-12-26T20:00:00Z" : null,
    download_url: ready ? link : null,
    download_url_expires_in: ready ? 300 : null,
  };
}

function session() {
  const value = new OrganiserSession({ origin: ORIGIN, storage: null });
  value.adopt(parseLogin(loginBody({})));
  return value;
}

/** Answers reads in order: each read takes the next answer, the last one repeats. */
function reads(...answers: Array<() => Response>): Handler {
  let index = 0;
  return () => {
    const answer =
      answers[Math.min(index, answers.length - 1)] ?? (() => json(599, {}));
    index += 1;
    return answer();
  };
}

function run(
  overrides: {
    active?: () => boolean;
    now?: () => number;
    pause?: (ms: number) => Promise<void>;
  } = {}
) {
  const onProgress = vi.fn();
  const pause = vi.fn(overrides.pause ?? (async () => undefined));
  return {
    onProgress,
    pause,
    run: {
      active: overrides.active ?? (() => true),
      now: overrides.now,
      onProgress,
      pause,
      pollMs: 15_000,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("usesBackgroundExport", () => {
  it("builds in the background from the start only for large events", () => {
    expect(usesBackgroundExport({ issued: LARGE_EVENT_TICKETS - 1 })).toBe(
      false
    );
    expect(usesBackgroundExport({ issued: LARGE_EVENT_TICKETS })).toBe(true);
    expect(usesBackgroundExport({ issued: 400 })).toBe(false);
  });
});

describe("progress wording", () => {
  it("says how long the server has been working, in words", () => {
    expect(elapsedWords(1)).toBe("1 second");
    expect(elapsedWords(45)).toBe("45 seconds");
    expect(elapsedWords(60)).toBe("1 minute");
    expect(elapsedWords(185)).toBe("3 minutes");
    expect(exportProgressText({ status: "queued", elapsedSeconds: 10 })).toBe(
      "Waiting for the server to start the scan list. 10 seconds so far. Keep this page open."
    );
    expect(
      exportProgressText({ status: "building", elapsedSeconds: 120 })
    ).toBe(
      "The server is building the scan list. 2 minutes so far. Keep this page open."
    );
  });
});

describe("buildScanExport", () => {
  it("starts the export, polls through queued and building, then returns the link", async () => {
    const spy = routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: reads(
        () => json(200, view("building")),
        () => json(200, view("ready"))
      ),
    });
    const { run: runOptions, onProgress } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({ ok: true, value: LINK });
    expect(onProgress.mock.calls.map(([next]) => next.status)).toEqual([
      "queued",
      "building",
    ]);
    expect(countCalls(spy, START)).toBe(1);
    expect(countCalls(spy, READ)).toBe(2);
    const start = spy.mock.calls[0]?.[0];
    expect(start?.headers.get("X-Barrels-Organisation")).toBe(ORGANISATION);
  });

  it("returns at once when the export is already ready, without polling", async () => {
    const spy = routeFetch({ [START]: () => json(202, view("ready")) });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({ ok: true, value: LINK });
    expect(countCalls(spy, READ)).toBe(0);
  });

  it("says why an export failed, using the server's code", async () => {
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("failed", { failure: "storage" })),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "export-failed", reason: "storage" },
    });
    if (!outcome.ok) {
      expect(problemMessage(outcome.problem)).toBe(
        "The server could not store the scan list. Try again."
      );
    }
  });

  it("names a list that was cut short while it was built", async () => {
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("failed", { failure: "incomplete" })),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    if (outcome.ok) {
      throw new Error("expected a failure");
    }
    expect(problemMessage(outcome.problem)).toContain("cut short");
  });

  it("says when the file has expired before it was saved", async () => {
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, { ...view("expired") }),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({ ok: false, problem: { kind: "export-expired" } });
    if (!outcome.ok) {
      expect(problemMessage(outcome.problem)).toContain("expired");
    }
  });

  it("treats a ready export with no link as a failure, never as a link", async () => {
    routeFetch({
      [START]: () => json(202, view("ready", { download_url: null })),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "export-failed", reason: "unexpected" },
    });
  });

  it("refuses a link that is not https, as a failed export", async () => {
    routeFetch({
      [START]: () =>
        json(
          202,
          view("ready", { download_url: "http://files.example.test/x.csv" })
        ),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "export-failed", reason: "unexpected" },
    });
  });

  it("does not read again after a rate limit if the screen has gone", async () => {
    let active = true;
    let waits = 0;
    const spy = routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: reads(() =>
        json(429, { detail: "Too many" }, { "Retry-After": "5" })
      ),
    });
    // The first wait is the poll gap; the second is the Retry-After, after which the screen goes.
    const { run: runOptions, pause } = run({
      active: () => active,
      pause: () => {
        waits += 1;
        if (waits === 2) {
          active = false;
        }
        return Promise.resolve();
      },
    });

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "download-stopped" },
    });
    expect(countCalls(spy, READ)).toBe(1);
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it("states the event is too large for one export (413 cap)", async () => {
    routeFetch({
      [START]: () => json(413, { detail: "Too many scans" }),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "export-too-large" },
    });
  });

  it("says the large exports are not available when the server answers 503", async () => {
    routeFetch({
      [START]: () => json(503, { detail: "Not configured" }),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "export-unavailable" },
    });
  });

  it("says what the rate limit allows at the start", async () => {
    routeFetch({
      [START]: () =>
        json(429, { detail: "Too many requests" }, { "Retry-After": "40" }),
    });
    const { run: runOptions } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    if (outcome.ok) {
      throw new Error("expected a rate limit");
    }
    expect(problemMessage(outcome.problem)).toBe(
      "Too many attempts. Try again in 40 seconds."
    );
  });

  it("waits for the server's Retry-After while polling, then goes on", async () => {
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: reads(
        () => json(429, { detail: "Too many" }, { "Retry-After": "7" }),
        () => json(200, view("ready"))
      ),
    });
    const { run: runOptions, pause } = run();

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({ ok: true, value: LINK });
    expect(pause).toHaveBeenCalledWith(7000);
  });

  it("stops waiting after the wait limit, and says so", async () => {
    let clock = 0;
    routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("building")),
    });
    const { run: runOptions } = run({
      now: () => clock,
      pause: () => {
        clock += EXPORT_WAIT_MS;
        return Promise.resolve();
      },
    });

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome).toEqual({
      ok: false,
      problem: { kind: "export-timed-out" },
    });
  });

  it("stops reading quietly once the screen has gone", async () => {
    const spy = routeFetch({
      [START]: () => json(202, view("queued")),
      [READ]: () => json(200, view("ready")),
    });
    const { run: runOptions } = run({ active: () => false });

    const outcome = await buildScanExport(
      session(),
      ORGANISATION,
      EVENT_ID,
      runOptions
    );

    expect(outcome.ok).toBe(false);
    expect(countCalls(spy, READ)).toBe(0);
  });
});
