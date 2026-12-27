import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_PROGRESS,
  isComplete,
  parseProgress,
  percentOf,
  readProgress,
  saveProgress,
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

describe("when the browser refuses storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps progress until the page is reloaded", () => {
    const refuse = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("window", {
      localStorage: { getItem: refuse, setItem: refuse },
    });
    saveProgress({ "math-lab/sets": 100 });
    expect(readProgress()).toEqual({ "math-lab/sets": 100 });
    expect(readProgress()).toBe(readProgress());
  });

  it("shows a new result over the older saved one when only saving fails", () => {
    let full = true;
    let saved = '{"math-lab/sets":67}';
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => saved,
        setItem: (_key: string, raw: string) => {
          if (full) {
            throw new Error("quota");
          }
          saved = raw;
        },
      },
    });
    saveProgress({ "math-lab/sets": 100 });
    expect(readProgress()).toEqual({ "math-lab/sets": 100 });
    full = false;
    saveProgress({ "math-lab/sets": 100, "myrote/a": 100 });
    expect(JSON.parse(saved)).toEqual({
      "math-lab/sets": 100,
      "myrote/a": 100,
    });
    expect(readProgress()).toEqual(JSON.parse(saved));
  });
});
