import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closedCount } from "@/components/position-list";
import { noticeState, watchNotice } from "@/lib/notices";

const tender = {
  opens: "2030-03-01",
  closes: "2030-03-20",
  closesTime: "15:00",
};
const DAY_MS = 86_400_000;

/** Watches a notice from a moment on and gives its state after each call. */
function watchFrom(moment: string, notice: Parameters<typeof watchNotice>[0]) {
  vi.setSystemTime(new Date(moment));
  const seen: string[] = [];
  const stop = watchNotice(notice, () =>
    seen.push(noticeState(notice, Date.now()))
  );
  return { seen, stop };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("window", new EventTarget());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("watchNotice", () => {
  it("closes a tender at its deadline, not a moment later", () => {
    const { seen } = watchFrom("2030-03-20T14:59:59-04:00", tender);
    vi.advanceTimersByTime(999);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["closed"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("opens at the start of the day and then waits for the deadline", () => {
    const { seen } = watchFrom("2030-02-28T23:59:59-04:00", tender);
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(["open"]);
    vi.advanceTimersByTime(19 * DAY_MS + 15 * 3_600_000);
    expect(seen).toEqual(["open", "closed"]);
  });

  it("holds a deadline further away than one browser timer can", () => {
    const { seen } = watchFrom("2030-01-01T00:00:00-04:00", {
      opens: "2029-12-01",
      closes: "2030-02-28",
    });
    vi.advanceTimersByTime(59 * DAY_MS - 1);
    expect(seen).not.toContain("closed");
    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toBe("closed");
  });

  it.each([
    ["document", "visibilitychange"],
    ["window", "pageshow"],
  ] as const)(
    "looks again when the reader comes back (%s %s)",
    (target, event) => {
      const { seen } = watchFrom("2030-03-20T14:00:00-04:00", tender);
      // The device slept past the deadline: the clock moved, no timer ran.
      vi.setSystemTime(new Date("2030-03-20T18:00:00-04:00"));
      globalThis[target].dispatchEvent(new Event(event));
      expect(seen).toEqual(["closed"]);
    }
  );

  it("stops when the page lets go", () => {
    const { seen, stop } = watchFrom("2030-03-20T14:59:59-04:00", tender);
    stop();
    vi.advanceTimersByTime(DAY_MS);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([]);
  });
});

describe("closedCount", () => {
  const positions = [{ closes: "2030-03-20" }, { closes: "2030-04-20" }];

  it("counts a position as over when its last day ends in Grenada", () => {
    vi.setSystemTime(new Date("2030-03-20T23:59:59-04:00"));
    const seen: number[] = [];
    watchNotice({ closes: "2030-03-20" }, () =>
      seen.push(closedCount(positions, Date.now()))
    );
    expect(closedCount(positions, Date.now())).toBe(0);
    vi.advanceTimersByTime(999);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([1]);
  });
});
