import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EndPassed } from "@/components/in-force";
import {
  CHECK_EVERY_MS,
  KeepCurrent,
  READ_EVERY_MS,
  READ_OFTEN_MS,
  ReadOften,
  SILENT_AFTER_MS,
} from "@/components/keep-current";
import { LinkedAlert } from "@/components/linked-alert";
import { fetchPublicAlert } from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";
import { warningVersion } from "@/lib/cap-alerts";
import { reportError } from "@/lib/report-error";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/cap", () => ({ fetchPublicAlert: vi.fn() }));

const CANT_TELL = "This page can't tell what is in effect now.";
const START = Date.parse("2027-02-02T12:00:00Z");

function shown(identifier: string, expires = "2027-02-02T18:00:00Z") {
  return {
    activeCount: 1,
    groups: [
      {
        alerts: [
          {
            areas: [],
            event: "Wind",
            expires,
            headline: "Strong wind",
            identifier,
            severity: "Severe",
            status: "Actual",
          },
        ],
        name: "Wind",
      },
    ],
    status: "ok",
  } satisfies AlertsResult;
}

const answers = (result: AlertsResult) =>
  vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ version: warningVersion(result) })
  );
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.spyOn(Math, "random").mockReturnValue(0);
  refresh.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("KeepCurrent", () => {
  it("reads the page again at the first check after a warning changed", async () => {
    const fetchMock = answers(shown("a"));
    vi.stubGlobal("fetch", fetchMock);
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    await pass(CHECK_EVERY_MS);
    // Without the cookie the gate before staging answers in place of the site.
    expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe("same-origin");
    expect(refresh).not.toHaveBeenCalled();
    vi.stubGlobal(
      "fetch",
      answers({ activeCount: 0, groups: [], status: "ok" })
    );
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps asking on a phone without AbortSignal.timeout, and gives up in time", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    vi.stubGlobal(
      "AbortSignal",
      class {
        // Safari before 16: no `timeout` here.
      }
    );
    const fetchMock = vi.fn(
      (_url: string, { signal }: RequestInit) =>
        new Promise<Response>((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    await pass(CHECK_EVERY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The first question hangs. The next one can only come once it is given up.
    fetchMock.mockImplementation(async () =>
      Response.json({ version: warningVersion(shown("b")) })
    );
    await pass(CHECK_EVERY_MS);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says that it stopped updating when the checks themselves break", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => {
      throw new Error("no answer from the browser");
    });
    await pass(SILENT_AFTER_MS - 1000);
    expect(screen.queryByRole("status")).toBeNull();
    await pass(CHECK_EVERY_MS + 1000);
    expect(screen.getByRole("status")).toHaveTextContent(
      "This page has stopped updating."
    );
  });

  it("keeps checking and reports each kind of check failure once", async () => {
    vi.stubGlobal("fetch", answers(shown("b")));
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const failures = ["router", "refresh"];
    let check = 0;
    refresh.mockImplementation(() => {
      const message = failures[check % failures.length];
      check += 1;
      throw new Error(message);
    });
    try {
      for (let times = 1; times <= 4; times += 1) {
        await pass(CHECK_EVERY_MS);
        expect(refresh).toHaveBeenCalledTimes(times);
      }
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledTimes(2);
      expect(reportError).toHaveBeenNthCalledWith(
        1,
        new Error("router"),
        "gms-keep-current"
      );
      expect(reportError).toHaveBeenNthCalledWith(
        2,
        new Error("refresh"),
        "gms-keep-current"
      );
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("counts the time that the page was on its way before it says what is in effect", async () => {
    // Asked for 20 s before it was there: the end shown may have passed 20 s earlier.
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      {
        requestStart: performance.now() - 20_000,
      } as PerformanceNavigationTiming,
    ]);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
    const alerts = shown("a", "2027-02-02T12:00:45Z");
    render(
      <>
        <KeepCurrent alerts={alerts} readAt={START} />
        <EndPassed time="2027-02-02T12:00:45Z" />
      </>
    );
    await pass(SILENT_AFTER_MS - 1);
    expect(screen.queryByText(CANT_TELL)).toBeNull();
    await pass(1001);
    expect(screen.getByText(CANT_TELL)).toBeInTheDocument();
    // It may have, but it isn't sure.
    expect(screen.getByRole("status")).not.toHaveTextContent("has passed");
  });

  it("reads everything again every two minutes without a change", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    await pass(READ_EVERY_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    await pass(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])(
    "reads a page that shows warnings within every half minute (random %s)",
    async (random) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      vi.stubGlobal("fetch", answers(shown("a")));
      const page = () => (
        <>
          <KeepCurrent alerts={shown("a")} readAt={Date.now()} />
          <ReadOften />
        </>
      );
      const often = render(page());
      refresh.mockImplementation(() => often.rerender(page()));
      for (let times = 1; times <= 4; times += 1) {
        await pass(READ_OFTEN_MS);
        expect(refresh).toHaveBeenCalledTimes(times);
      }
      // Another page without them: back to two minutes.
      often.rerender(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
      await pass(CHECK_EVERY_MS);
      refresh.mockReset();
      await pass(READ_EVERY_MS - 2 * CHECK_EVERY_MS);
      expect(refresh).not.toHaveBeenCalled();
    }
  );

  it("tries again in half a minute when a linked warning could not be loaded", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    vi.mocked(fetchPublicAlert).mockResolvedValue({ status: "unavailable" });
    render(
      <>
        <KeepCurrent alerts={shown("a")} readAt={Date.now()} />
        {await LinkedAlert({ identifier: "a" })}
      </>
    );
    await pass(READ_OFTEN_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("reads the page at the answer of a slow check, not at the one after it", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    let asked = 0;
    vi.stubGlobal("fetch", async () => {
      asked += 1;
      if (asked > 1) await new Promise((resolve) => setTimeout(resolve, 5000));
      return Response.json({ version: warningVersion(shown("a")) });
    });
    render(
      <>
        <KeepCurrent alerts={shown("a")} readAt={Date.now()} />
        <ReadOften />
      </>
    );
    // Asked after 24 s, before the reading is due, and answered after 29 s.
    await pass(28_999);
    expect(refresh).not.toHaveBeenCalled();
    await pass(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([1000, 4000, 7000])(
    "keeps its times when each answer takes %s ms",
    async (takes) => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      const asked: number[] = [];
      vi.stubGlobal("fetch", async () => {
        asked.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, takes));
        return Response.json({ version: warningVersion(shown("a")) });
      });
      const page = () => (
        <>
          <KeepCurrent alerts={shown("a")} readAt={Date.now()} />
          <ReadOften />
        </>
      );
      const view = render(page());
      const reads = [START];
      refresh.mockImplementation(() => {
        reads.push(Date.now());
        view.rerender(page());
      });
      // In steps: React takes a new page in only between them.
      for (let second = 0; second < 180; second += 1) await pass(1000);
      const longest = (times: number[]) =>
        Math.max(...times.slice(1).map((time, i) => time - (times[i] ?? 0)));
      expect(longest([START, ...asked])).toBeLessThanOrEqual(CHECK_EVERY_MS);
      expect(longest(reads)).toBeLessThanOrEqual(30_000);
      expect(reads.length).toBeLessThan(10);
    }
  );

  it.each(["during", "between"])(
    "keeps its times when the device's clock is set back an hour %s checks",
    async (moment) => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      const asked: number[] = [];
      const setBack = () => vi.setSystemTime(Date.now() - 3_600_000);
      const answer = answers(shown("a"));
      vi.stubGlobal("fetch", (url: string) => {
        asked.push(performance.now());
        if (moment === "during" && asked.length === 1) setBack();
        return answer(url);
      });
      render(
        <>
          <KeepCurrent alerts={shown("a")} readAt={Date.now()} />
          <ReadOften />
        </>
      );
      const start = performance.now();
      const reads: number[] = [];
      refresh.mockImplementation(() => reads.push(performance.now() - start));
      await pass(CHECK_EVERY_MS + 1000);
      if (moment === "between") setBack();
      await pass(14_000);
      expect(asked.length).toBeGreaterThan(1);
      expect(reads[0]).toBeLessThanOrEqual(30_000);
      // The reading hangs, so the page must say so in time, too.
      await pass(SILENT_AFTER_MS);
      expect(screen.getByRole("status")).toHaveTextContent("stopped updating");
    }
  );

  it("keeps its times when the server's clock went back an hour", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    const page = (readAt: number) => (
      <>
        <KeepCurrent alerts={shown("a")} readAt={readAt} />
        <ReadOften />
      </>
    );
    const view = render(page(START));
    await pass(1000);
    const earlier = START - 3_600_000;
    view.rerender(page(earlier));
    await pass(READ_OFTEN_MS - 1000);
    expect(refresh).not.toHaveBeenCalled();
    await pass(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    // The answer has the same time again, as from a kept copy: no quick second reading.
    refresh.mockClear();
    view.rerender(page(earlier));
    await pass(READ_OFTEN_MS - 1000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("counts the time that a device slept", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    vi.setSystemTime(START + READ_EVERY_MS);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("reads the page every half minute when the site knows no version", async () => {
    let up = true;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "HEAD"
        ? new Response(null, { status: up ? 200 : 502 })
        : new Response(null, { status: 404 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const page = () => <KeepCurrent alerts={shown("a")} readAt={Date.now()} />;
    const view = render(page());
    refresh.mockImplementation(() => view.rerender(page()));
    for (let second = 0; second < 90; second += 1) await pass(1000);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("status")).toBeNull();
    // The page itself doesn't answer: reading it would bring the browser's error page.
    up = false;
    for (let second = 0; second < 60; second += 1) await pass(1000);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("status")).toHaveTextContent("stopped updating");
  });

  it("says at once that the warnings can't be read when the site says so", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ version: null }, { status: 503 })
    );
    const { rerender } = render(
      <KeepCurrent alerts={shown("a")} readAt={Date.now()} />
    );
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    // The page now says it itself, and there was an answer: no notice, no more reads.
    rerender(
      <KeepCurrent alerts={{ status: "unavailable" }} readAt={Date.now()} />
    );
    await pass(4 * CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks nothing while the page is hidden, and at once when it is back", async () => {
    const fetchMock = answers(shown("a"));
    vi.stubGlobal("fetch", fetchMock);
    const state = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    await pass(10 * CHECK_EVERY_MS);
    expect(fetchMock).not.toHaveBeenCalled();
    state.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    // The new page gets a moment to come before the old one says that it stopped.
    await pass(7999);
    expect(screen.queryByRole("status")).toBeNull();
    await pass(1);
    expect(screen.getByRole("status")).toHaveTextContent("stopped updating");
  });

  it("reads the page again when the reader is back after a few seconds", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    const state = vi.spyOn(document, "visibilityState", "get");
    const turn = (to: DocumentVisibilityState) =>
      act(async () => {
        state.mockReturnValue(to);
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
      });
    const page = () => <KeepCurrent alerts={shown("a")} readAt={Date.now()} />;
    const view = render(page());
    refresh.mockImplementation(() => view.rerender(page()));
    await pass(5000);
    await turn("hidden");
    await pass(3000);
    expect(refresh).not.toHaveBeenCalled();
    await turn("visible");
    expect(refresh).toHaveBeenCalledTimes(1);
    // Once: after that the page keeps its usual times.
    await pass(4 * CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    // Back without an answer: the page waits for one and then reads itself again.
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
    await turn("hidden");
    await turn("visible");
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", answers(shown("a")));
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["no connection", () => Promise.reject(new TypeError("down"))],
    ["an error page", async () => new Response("<html>", { status: 502 })],
    ["a page in place of the answer", async () => new Response("<html>")],
    [
      "a server error with a page",
      async () => new Response("<html>", { status: 503 }),
    ],
  ])(
    "says that it stopped updating after %s, and keeps the page",
    async (_, answer) => {
      vi.stubGlobal("fetch", answer);
      const { rerender } = render(
        <KeepCurrent alerts={shown("a")} readAt={START} />
      );
      await pass(SILENT_AFTER_MS - 1);
      expect(screen.queryByRole("status")).toBeNull();
      await pass(1);
      const notice = screen.getByRole("status");
      expect(notice).toHaveTextContent("This page has stopped updating.");
      expect(notice).toHaveTextContent("Last update: Today at 8:00 a.m.");
      expect(notice).not.toHaveTextContent("shown here has passed");
      // Next.js would put the browser's error page in its place.
      expect(refresh).not.toHaveBeenCalled();

      vi.stubGlobal("fetch", answers(shown("a")));
      await pass(CHECK_EVERY_MS);
      expect(refresh).toHaveBeenCalledTimes(1);
      // The light check answers; the page itself may still hang.
      await pass(4 * CHECK_EVERY_MS);
      expect(notice).toHaveTextContent("Last update: Today at 8:00 a.m.");
      rerender(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
      expect(screen.queryByRole("status")).toBeNull();
      await pass(CHECK_EVERY_MS);
      expect(screen.queryByRole("status")).toBeNull();
    }
  );

  it("says so when checks answer but the page can't be read again", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    render(
      <>
        <KeepCurrent alerts={shown("a")} readAt={START} />
        <ReadOften />
      </>
    );
    // Confirmed for the last time when its reading was asked for.
    await pass(READ_OFTEN_MS + SILENT_AFTER_MS - 1);
    expect(screen.queryByRole("status")).toBeNull();
    await pass(1);
    expect(screen.getByRole("status")).toHaveTextContent("stopped updating");
  });

  it("says so half a minute after a change that it could not read", async () => {
    vi.stubGlobal("fetch", answers(shown("b")));
    render(<KeepCurrent alerts={shown("a")} readAt={START} />);
    await pass(SILENT_AFTER_MS);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Last update: Today at 8:00 a.m."
    );
  });

  it("does not claim an earlier update when it was opened in an outage", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
    const { rerender } = render(
      <KeepCurrent alerts={{ status: "unavailable" }} readAt={START} />
    );
    await pass(4 * CHECK_EVERY_MS);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("still can't read the warnings");
    expect(notice).not.toHaveTextContent("Last update");

    vi.stubGlobal("fetch", answers(shown("a")));
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says so in half a minute when the connection hangs, too", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, { signal }: RequestInit) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        })
    );
    // jsdom's own timeout signal doesn't follow the test's clock.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const stop = new AbortController();
      setTimeout(() => stop.abort(new Error("timeout")), ms);
      return stop.signal;
    });
    render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
    await pass(SILENT_AFTER_MS);
    expect(screen.getByRole("status")).toHaveTextContent("stopped updating");
  });

  it.each([0, 0.5, 1])(
    "says so in half a minute when checks fail at once and then hang (random %s)",
    async (random) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      let asked = 0;
      vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => {
        asked += 1;
        return new Promise((_, reject) => {
          if (asked === 1) reject(new TypeError("down"));
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      });
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(new Error("timeout")), ms);
        return stop.signal;
      });
      render(<KeepCurrent alerts={shown("a")} readAt={Date.now()} />);
      await pass(SILENT_AFTER_MS - 1);
      expect(screen.queryByRole("status")).toBeNull();
      await pass(1);
      expect(screen.getByRole("status")).toHaveTextContent("stopped updating");
    }
  );

  it("says when a warning on a page without updates is over", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
    render(
      <KeepCurrent
        alerts={shown("a", "2027-02-02T12:00:30Z")}
        readAt={Date.now()}
      />
    );
    await pass(4 * CHECK_EVERY_MS);
    expect(screen.getByRole("status")).toHaveTextContent(
      "A start or end time shown here has passed since then."
    );
  });
});
