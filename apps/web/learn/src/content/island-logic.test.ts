import { afterEach, describe, expect, it, vi } from "vitest";
import { BROKEN, FAULTS, FIXED, verify } from "@/island/repair.js";
import { evaluate } from "@/island/sheet.js";
import { restore } from "@/island/store.js";

const run = (formula: string) => evaluate({ A1: formula }, "A1");

describe("the game's spreadsheet", () => {
  it("works out ordinary formulas", () => {
    expect(run("=(4+6)*2")).toBe(20);
    expect(evaluate({ A1: "3", A2: "4", A3: "=SUM(A1:A2)" }, "A3")).toBe(7);
  });

  it("names the fault when there is no number as an answer", () => {
    for (const formula of ["=(-1)^0.5", "=10^999"]) {
      expect(() => run(formula), formula).toThrow("no number");
    }
    expect(() => run("=1/0")).toThrow("divide by zero");
  });
});

describe("the repair job", () => {
  it("accepts every repair and refuses the broken sheet", () => {
    for (const fault of FAULTS) {
      expect(verify(FIXED, fault), fault.cell).toBe("");
      expect(verify(BROKEN, fault), fault.cell).not.toBe("");
    }
  });
});

describe("the game's saved progress", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("starts afresh from damaged text and keeps the good parts", () => {
    const empty = { points: 0, m: {}, done: {}, q: {} };
    for (const saved of [null, [], "x", { points: "9", m: [], q: 1 }]) {
      expect(restore(saved), JSON.stringify(saved)).toEqual(empty);
    }
    const good = { l: 1, due: 2, seen: 3 };
    expect(restore({ points: 5, m: { "1.1": good, "1.2": { l: 1 } } })).toEqual(
      { ...empty, points: 5, m: { "1.1": good } }
    );
  });

  it("does not overwrite what another tab saved", async () => {
    const saved = new Map<string, string>();
    let otherTabSaved:
      | ((e: { key: string; newValue: string }) => void)
      | undefined;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.stubGlobal(
      "addEventListener",
      (_: string, listener: NonNullable<typeof otherTabSaved>) => {
        otherTabSaved = listener;
      }
    );
    vi.resetModules();
    const store = await import("@/island/store.js");

    otherTabSaved?.({
      key: "digital-grenada-mvp",
      newValue: JSON.stringify({ points: 40, done: { tower: 1 } }),
    });
    store.record("1.1", true);

    expect(store.state.points).toBe(50);
    expect(store.state.done).toEqual({ tower: 1 });
    expect(JSON.parse(saved.get("digital-grenada-mvp") ?? "{}").points).toBe(
      50
    );
  });
});
