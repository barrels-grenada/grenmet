import { describe, expect, it, vi } from "vitest";
import { NO_MENU_RIGHTS } from "@/navigation/sidebar-items";
import { MENU_RIGHTS_TIMEOUT_MS, ownMenuRights } from "./own-menu-rights";

function rights(keys: string[], superuser = false) {
  return ownMenuRights("token", {
    readMyAccess: () =>
      Promise.resolve({ is_superuser: superuser, permission_keys: keys }),
    report: vi.fn(),
  });
}

describe("ownMenuRights", () => {
  it.each([
    [
      "a supervisor",
      ["janitorial.view", "janitorial.shifts.manage"],
      true,
      true,
    ],
    ["a viewer", ["janitorial.view"], true, false],
    ["a cleaner", ["janitorial.work"], false, false],
    ["a forecaster", ["eregister.view"], false, false],
    ["nobody's viewer", ["janitorial.shifts.manage"], false, false],
  ])(
    "gives %s the right menu",
    async (_who, keys, janitor, janitorProblems) => {
      expect(await rights(keys)).toMatchObject({ janitor, janitorProblems });
    }
  );

  it("counts an administrator as holding every right", async () => {
    expect(await rights([], true)).toEqual({
      janitor: true,
      janitorProblems: true,
      qualityLimits: true,
      qualityMetrics: true,
    });
  });

  it.each([
    ["no quality right", ["eregister.view"], false, false],
    ["the metrics right", ["eregister.qms.read"], true, false],
    ["the limits right", ["eregister.qc_limits.read"], false, true],
  ])(
    "shows the quality pages by right: %s",
    async (_who, keys, qualityMetrics, qualityLimits) => {
      expect(await rights(keys)).toMatchObject({
        qualityLimits,
        qualityMetrics,
      });
    }
  );

  it("does not let a slow answer hold up the page", async () => {
    vi.useFakeTimers();
    try {
      const report = vi.fn();
      const answer = ownMenuRights("token", {
        // Never answers, whatever it is given: the limit must not depend on it.
        readMyAccess: () => new Promise(() => undefined),
        report,
      });
      await vi.advanceTimersByTimeAsync(MENU_RIGHTS_TIMEOUT_MS);
      expect(await answer).toEqual(NO_MENU_RIGHTS);
      expect(report).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the entry out and reports when the rights cannot be read", async () => {
    const report = vi.fn();
    const failure = new Error("unavailable");
    expect(
      await ownMenuRights("token", {
        readMyAccess: () => Promise.reject(failure),
        report,
      })
    ).toEqual(NO_MENU_RIGHTS);
    expect(report).toHaveBeenCalledWith(failure, "menu-rights");
  });
});
