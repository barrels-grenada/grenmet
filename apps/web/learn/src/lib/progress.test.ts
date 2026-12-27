import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_PROGRESS,
  isComplete,
  parseProgress,
  percentOf,
  withoutResult,
  withResult,
} from "@/lib/progress";

describe("saved progress", () => {
  it("reads nothing from missing, broken or foreign text", () => {
    for (const raw of [null, "", "{", "[1]", '"x"', "null"]) {
      expect(parseProgress(raw)).toEqual({});
    }
  });

  it("drops values that are not percentages", () => {
    expect(parseProgress('{"a":67,"b":"100","c":-1,"d":101,"e":100}')).toEqual({
      a: 67,
      e: 100,
    });
  });

  it("keeps the best result", () => {
    const first = withResult(EMPTY_PROGRESS, "math-lab/sets", 67);
    expect(withResult(first, "math-lab/sets", 33)).toEqual(first);
    expect(withResult(first, "math-lab/sets", 100)["math-lab/sets"]).toBe(100);
  });

  it("can take a result away and tells a full result from a part one", () => {
    const saved = { "myrote/a": 100, "math-lab/b": 67 };
    expect(withoutResult(saved, "myrote/a")).toEqual({ "math-lab/b": 67 });
    expect(isComplete(saved, "myrote/a")).toBe(true);
    expect(isComplete(saved, "math-lab/b")).toBe(false);
  });

  it("rounds a result to a whole percentage", () => {
    expect(percentOf(2, 3)).toBe(67);
    expect(percentOf(0, 0)).toBe(0);
  });
});

describe("saving in the browser", () => {
  /** Shared by every tab, as localStorage is. */
  let stored: string | null;
  let refuses: "nothing" | "reading" | "saving" | "everything";
  const saved = () => JSON.parse(stored ?? "{}");

  /** A fresh copy of the module is a new tab, or this one after a reload. */
  const openTab = () => {
    vi.resetModules();
    return import("@/lib/progress");
  };

  beforeEach(() => {
    stored = null;
    refuses = "nothing";
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          if (refuses === "reading" || refuses === "everything") {
            throw new Error("blocked");
          }
          return stored;
        },
        setItem: (_key: string, raw: string) => {
          if (refuses === "saving" || refuses === "everything") {
            throw new Error("quota");
          }
          stored = raw;
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("saves results and gives the same object until one changes", async () => {
    const tab = await openTab();
    tab.saveResult("math-lab/sets", 67);
    tab.saveResult("math-lab/sets", 33);
    tab.saveResult("myrote/a", 100);
    expect(saved()).toEqual({ "math-lab/sets": 67, "myrote/a": 100 });
    expect(tab.readProgress()).toEqual(saved());
    expect(tab.readProgress()).toBe(tab.readProgress());
    tab.removeResult("myrote/a");
    expect(tab.readProgress()).toEqual({ "math-lab/sets": 67 });
  });

  it("keeps results until reload when storage is blocked", async () => {
    refuses = "everything";
    const tab = await openTab();
    tab.saveResult("math-lab/sets", 100);
    expect(tab.readProgress()).toEqual({ "math-lab/sets": 100 });
    expect(tab.readProgress()).toBe(tab.readProgress());
    const reloaded = await openTab();
    expect(reloaded.readProgress()).toEqual({});
  });

  it("shows an unsaved result over the older saved one, then saves it", async () => {
    stored = '{"math-lab/sets":67}';
    refuses = "saving";
    const tab = await openTab();
    tab.saveResult("math-lab/sets", 100);
    expect(tab.readProgress()).toEqual({ "math-lab/sets": 100 });
    refuses = "nothing";
    tab.saveResult("myrote/a", 100);
    expect(saved()).toEqual({ "math-lab/sets": 100, "myrote/a": 100 });
  });

  it("writes nothing over saved progress it cannot read", async () => {
    stored = '{"math-lab/sets":100}';
    refuses = "reading";
    const tab = await openTab();
    tab.saveResult("myrote/a", 100);
    tab.saveResult("myrote/b", 100);
    expect(saved()).toEqual({ "math-lab/sets": 100 });
    expect(tab.readProgress()).toEqual({ "myrote/a": 100, "myrote/b": 100 });
    refuses = "nothing";
    tab.removeResult("myrote/b");
    expect(saved()).toEqual({ "math-lab/sets": 100, "myrote/a": 100 });
  });

  it("never writes an unsaved result over a better one from another tab", async () => {
    refuses = "saving";
    const first = await openTab();
    first.saveResult("math-lab/sets", 67);
    refuses = "nothing";
    const second = await openTab();
    second.saveResult("math-lab/sets", 100);
    second.saveResult("it-lab/files", 100);
    expect(first.readProgress()["math-lab/sets"]).toBe(100);
    first.saveResult("myrote/a", 100);
    expect(saved()).toEqual({
      "it-lab/files": 100,
      "math-lab/sets": 100,
      "myrote/a": 100,
    });
  });

  it("does not take away a lesson another tab finished after the failed removal", async () => {
    stored = '{"myrote/a":100,"myrote/b":100}';
    refuses = "saving";
    const first = await openTab();
    const onStorage = vi.fn<(event: unknown) => void>();
    Object.assign(window, {
      addEventListener: (_type: string, listener: typeof onStorage) =>
        onStorage.mockImplementation(listener),
    });
    first.subscribeProgress(() => undefined);
    first.removeResult("myrote/a");
    first.removeResult("myrote/b");
    refuses = "nothing";
    const second = await openTab();
    const inSecond = (change: () => void) => {
      const oldValue = stored;
      change();
      onStorage({
        key: "barrels-learn-progress-v1",
        newValue: stored,
        oldValue,
      });
    };
    inSecond(() => second.removeResult("myrote/a"));
    inSecond(() => second.saveResult("myrote/a", 100));
    expect(first.readProgress()).toEqual({ "myrote/a": 100 });
    first.saveResult("math-lab/sets", 67);
    expect(saved()).toEqual({ "math-lab/sets": 67, "myrote/a": 100 });
  });

  it("keeps a lesson taken away while saving failed, and its later return", async () => {
    stored = '{"myrote/a":100,"myrote/b":100}';
    refuses = "saving";
    const tab = await openTab();
    tab.removeResult("myrote/a");
    expect(tab.readProgress()).toEqual({ "myrote/b": 100 });
    refuses = "nothing";
    tab.removeResult("myrote/b");
    expect(saved()).toEqual({});
    refuses = "saving";
    tab.removeResult("myrote/a");
    tab.saveResult("myrote/a", 100);
    expect(tab.readProgress()).toEqual({ "myrote/a": 100 });
  });
});
