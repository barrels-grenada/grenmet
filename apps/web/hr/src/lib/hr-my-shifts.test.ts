import { afterEach, describe, expect, it, vi } from "vitest";
import { loadMyShifts } from "./hr-my-shifts";
import { loadMyRoster } from "./hr-roster";

vi.mock("./hr-roster", () => ({ loadMyRoster: vi.fn() }));
afterEach(() => vi.useRealTimers());

describe("loadMyShifts", () => {
  it("reads the person's own roster within the API's 92 days", async () => {
    vi.mocked(loadMyRoster).mockResolvedValue({ ok: true, value: [] });
    const window = { end: "2027-02-22", start: "2026-11-24" };
    expect(await loadMyShifts("tok-1", "2026-12-24")).toEqual({
      byDay: {},
      ...window,
    });
    expect(loadMyRoster).toHaveBeenCalledWith("tok-1", window);
  });

  it("gives null for a refused, failed or slow read", async () => {
    vi.mocked(loadMyRoster).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(await loadMyShifts("tok-1", "2026-12-24")).toBeNull();

    vi.useFakeTimers();
    vi.mocked(loadMyRoster).mockReturnValue(
      new Promise(() => {
        /* never answers */
      })
    );
    const slow = loadMyShifts("tok-1", "2026-12-24");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await slow).toBeNull();
  });
});
