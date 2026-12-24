import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRefresh } from "./live-refresh";

const refresh = vi.fn();
// One stable router object, as the real useRouter returns — a fresh object per
// render would restart the interval on every state update.
const router = { refresh };
const page = vi.hoisted(() => ({ waits: false }));
vi.mock("@/lib/page-account-client", () => ({
  waitsForItsAccount: () => page.waits,
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeEach(() => {
  refresh.mockClear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("LiveRefresh", () => {
  it("re-fetches on the interval and stops when paused", () => {
    render(<LiveRefresh intervalMs={1000} />);

    advance(2100);
    expect(refresh).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Pause auto-refresh" }));
    advance(5000);
    expect(refresh).toHaveBeenCalledTimes(2);

    fireEvent.click(
      screen.getByRole("button", { name: "Resume auto-refresh" })
    );
    advance(1100);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("skips the interval while the tab is hidden, but still refreshes on demand", () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    render(<LiveRefresh intervalMs={1000} />);

    advance(3100);
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
  });

  it("holds the timer for typed work while the page waits for its own account", () => {
    page.waits = true;
    const { rerender } = render(
      <>
        <LiveRefresh intervalMs={1000} />
        <form data-unsent="" />
      </>
    );
    advance(3100);
    expect(refresh).not.toHaveBeenCalled();
    page.waits = false;
    advance(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Nothing typed: the page stays current.
    page.waits = true;
    rerender(<LiveRefresh intervalMs={1000} />);
    advance(1000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("reports the age of the data it is showing", () => {
    render(<LiveRefresh intervalMs={60_000} />);

    advance(0);
    expect(screen.getByText("Updated just now")).toBeInTheDocument();

    advance(12_000);
    expect(screen.getByText("Updated 12s ago")).toBeInTheDocument();
  });
});

describe("LiveRefresh and the session idle timeout", () => {
  it("flags a timer refresh as background, and a manual one as activity", async () => {
    const cookies = new Map<string, string>();
    vi.stubGlobal("cookieStore", {
      delete: (name: string) => Promise.resolve(void cookies.delete(name)),
      set: ({ name, value }: { name: string; value: string }) =>
        Promise.resolve(void cookies.set(name, value)),
    });
    const seen: boolean[] = [];
    refresh.mockImplementation(() => seen.push(cookies.has("bg_refresh")));
    render(<LiveRefresh intervalMs={1000} />);

    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(seen.at(-1)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(seen.at(-1)).toBe(false);

    refresh.mockReset();
    vi.unstubAllGlobals();
  });

  it("stops refreshing after ten minutes without input", async () => {
    render(<LiveRefresh intervalMs={60_000} />);

    await act(() => vi.advanceTimersByTimeAsync(9 * 60_000));
    const before = refresh.mock.calls.length;
    expect(before).toBeGreaterThan(0);

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(refresh.mock.calls.length).toBe(before + 1);
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(refresh.mock.calls.length).toBe(before + 1);

    fireEvent.keyDown(window, { key: "a" });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(refresh.mock.calls.length).toBe(before + 2);
  });
});
