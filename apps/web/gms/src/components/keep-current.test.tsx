import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_EVERY_MS,
  KeepCurrent,
  REFRESH_EVERY_MS,
} from "@/components/keep-current";
import type { AlertsResult } from "@/lib/cap-alerts";
import { warningVersion } from "@/lib/cap-alerts";

const { refresh, page } = vi.hoisted(() => ({
  page: { path: "/" },
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => page.path,
  useRouter: () => ({ refresh }),
}));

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
  page.path = "/";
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
    render(<KeepCurrent alerts={shown("a")} />);
    await pass(2 * CHECK_EVERY_MS);
    // Without the cookie the gate before staging answers in place of the site.
    expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe("same-origin");
    refresh.mockReset();
    vi.stubGlobal(
      "fetch",
      answers({ activeCount: 0, groups: [], status: "ok" })
    );
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reads the page once more after a change, for copies that were behind", async () => {
    vi.stubGlobal("fetch", answers(shown("b")));
    const { rerender } = render(<KeepCurrent alerts={shown("a")} />);
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<KeepCurrent alerts={shown("b")} />);
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    await pass(4 * CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("reads everything again every two minutes without a change", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    render(<KeepCurrent alerts={shown("a")} />);
    // Once when all its parts are settled, then every two minutes.
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await pass(REFRESH_EVERY_MS - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("reads another page once more too, when its parts are settled", async () => {
    vi.stubGlobal("fetch", answers(shown("a")));
    const { rerender } = render(<KeepCurrent alerts={shown("a")} />);
    await pass(2 * CHECK_EVERY_MS - 1000);
    refresh.mockReset();
    page.path = "/alerts/a";
    rerender(<KeepCurrent alerts={shown("a")} />);
    // One second later is too soon: a part can still be as old as before.
    await pass(1000);
    expect(refresh).not.toHaveBeenCalled();
    await pass(CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await pass(4 * CHECK_EVERY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while the page is hidden, and at once when it is back", async () => {
    const fetchMock = answers(shown("a"));
    vi.stubGlobal("fetch", fetchMock);
    const state = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    render(<KeepCurrent alerts={shown("a")} />);
    await pass(10 * CHECK_EVERY_MS);
    expect(fetchMock).not.toHaveBeenCalled();
    state.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no connection", () => Promise.reject(new TypeError("down"))],
    ["an error page", async () => new Response("<html>", { status: 502 })],
    ["a page in place of the answer", async () => new Response("<html>")],
    [
      "warnings that cannot be read",
      async () => Response.json({ version: null }, { status: 503 }),
    ],
  ])(
    "says that it stopped updating after %s, and keeps the page",
    async (_, answer) => {
      vi.stubGlobal("fetch", answer);
      render(<KeepCurrent alerts={shown("a")} />);
      await pass(2 * CHECK_EVERY_MS);
      expect(screen.queryByRole("status")).toBeNull();
      await pass(2 * CHECK_EVERY_MS);
      const notice = screen.getByRole("status");
      expect(notice).toHaveTextContent("This page has stopped updating.");
      expect(notice).toHaveTextContent("Last update: Today at 8:00 a.m.");
      expect(notice).not.toHaveTextContent("has started or ended");
      // Next.js would put the browser's error page in its place.
      expect(refresh).not.toHaveBeenCalled();

      vi.stubGlobal("fetch", answers(shown("a")));
      await pass(CHECK_EVERY_MS);
      expect(screen.queryByRole("status")).toBeNull();
      expect(refresh).toHaveBeenCalledTimes(1);
    }
  );

  it("does not claim an earlier update when it was opened in an outage", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ version: null }, { status: 503 })
    );
    render(<KeepCurrent alerts={{ status: "unavailable" }} />);
    await pass(4 * CHECK_EVERY_MS);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("still can't read the warnings");
    expect(notice).not.toHaveTextContent("Last update");

    vi.stubGlobal("fetch", answers(shown("a")));
    await pass(CHECK_EVERY_MS);
    expect(screen.queryByRole("status")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says when a warning on a page without updates is over", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
    render(<KeepCurrent alerts={shown("a", "2027-02-02T12:00:30Z")} />);
    await pass(4 * CHECK_EVERY_MS);
    expect(screen.getByRole("status")).toHaveTextContent(
      "A warning shown here has started or ended since then."
    );
  });
});
