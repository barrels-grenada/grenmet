// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ATTEMPT_MAX_AGE_MS,
  deleteRecords,
  sweepExpiredAttempts,
  unsettledRecords,
  voidSlot,
} from "@/lib/sale-attempt";

const VOID_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const KEY = "shopkeeper.void.u-1.b-1.s-1";
const NOW = 1_800_000_000_000;

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe("voidSlot", () => {
  it("writes the void id with a save time under the per person and business key", () => {
    const slot = voidSlot(window.localStorage, "u-1", "b-1", "s-1");
    slot.current = { voidId: VOID_ID };
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    expect(stored.voidId).toBe(VOID_ID);
    expect(typeof stored.savedAt).toBe("number");
    expect(Object.keys(stored).sort()).toEqual(["savedAt", "voidId"]);
  });

  it("restores a fresh record after a restart", () => {
    voidSlot(window.localStorage, "u-1", "b-1", "s-1").current = {
      voidId: VOID_ID,
    };
    const again = voidSlot(window.localStorage, "u-1", "b-1", "s-1");
    expect(again.current).toEqual({ voidId: VOID_ID });
  });

  it("does not see another person's or business's record", () => {
    voidSlot(window.localStorage, "u-1", "b-1", "s-1").current = {
      voidId: VOID_ID,
    };
    expect(
      voidSlot(window.localStorage, "u-2", "b-1", "s-1").current
    ).toBeNull();
    expect(
      voidSlot(window.localStorage, "u-1", "b-2", "s-1").current
    ).toBeNull();
  });

  it.each([
    [
      "older than 24 hours",
      { voidId: VOID_ID, savedAt: Date.now() - ATTEMPT_MAX_AGE_MS - 1000 },
    ],
    ["without a save time", { voidId: VOID_ID }],
    ["saved in the future", { voidId: VOID_ID, savedAt: Date.now() + 60_000 }],
    ["with a bad id", { voidId: "nope", savedAt: Date.now() }],
  ])("drops a record %s", (_name, record) => {
    window.localStorage.setItem(KEY, JSON.stringify(record));
    const slot = voidSlot(window.localStorage, "u-1", "b-1", "s-1");
    expect(slot.current).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("forgets the record when cleared", () => {
    const slot = voidSlot(window.localStorage, "u-1", "b-1", "s-1");
    slot.current = { voidId: VOID_ID };
    slot.current = null;
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});

describe("sweepExpiredAttempts", () => {
  it("removes expired or unreadable sale and void records and keeps fresh ones", () => {
    const store = window.localStorage;
    store.setItem(
      "shopkeeper.sale.u-1.old",
      JSON.stringify({ savedAt: NOW - ATTEMPT_MAX_AGE_MS - 1 })
    );
    store.setItem(
      "shopkeeper.sale.u-1.fresh",
      JSON.stringify({ savedAt: NOW - 1000 })
    );
    store.setItem("shopkeeper.sale.u-1.nostamp", "{}");
    store.setItem("shopkeeper.sale.u-1.junk", "not json");
    store.setItem(
      "shopkeeper.void.u-1.b.old",
      JSON.stringify({ voidId: VOID_ID, savedAt: NOW - ATTEMPT_MAX_AGE_MS - 1 })
    );
    store.setItem(
      "shopkeeper.void.u-1.b.fresh",
      JSON.stringify({ voidId: VOID_ID, savedAt: NOW - 1000 })
    );
    store.setItem("pwa-kit.install.shopkeeper", "{}");
    sweepExpiredAttempts(store, NOW);
    expect(Object.keys(store).sort()).toEqual([
      "pwa-kit.install.shopkeeper",
      "shopkeeper.sale.u-1.fresh",
      "shopkeeper.void.u-1.b.fresh",
    ]);
  });

  it("leaves storage that cannot be listed alone", () => {
    expect(() => sweepExpiredAttempts(null, NOW)).not.toThrow();
  });
});

describe("deleteRecords", () => {
  it("removes the counted records of one person and nothing else", () => {
    const store = window.localStorage;
    store.setItem("shopkeeper.sale.u-1.b-1", "{}");
    store.setItem(KEY, "{}");
    store.setItem("shopkeeper.sale.u-2.b-1", "{}");
    store.setItem("pwa-kit.install.shopkeeper", "{}");
    const counted = unsettledRecords(store, "u-1").map((key) => ({ key }));
    expect(counted).toHaveLength(2);
    // Sent from another window after the screen had counted.
    store.setItem("shopkeeper.sale.u-1.b-2", "{}");
    deleteRecords(store, counted);
    expect(Object.keys(store).sort()).toEqual([
      "pwa-kit.install.shopkeeper",
      "shopkeeper.sale.u-1.b-2",
      "shopkeeper.sale.u-2.b-1",
    ]);
  });

  it("leaves a new sale that took the counted one's place", () => {
    const store = window.localStorage;
    const at = "shopkeeper.sale.u-1.b-1";
    const savedAt = Date.now();
    const sale = (id: string) => JSON.stringify({ body: { id }, savedAt });
    store.setItem(at, sale("first"));
    store.setItem(KEY, JSON.stringify({ voidId: VOID_ID }));
    const counted = unsettledRecords(store, "u-1").map((key) => ({ key }));
    store.setItem(at, sale("second"));
    deleteRecords(store, counted);
    expect(store.getItem(at)).toBe(sale("second"));
    expect(store.getItem(KEY)).toBeNull();
  });
});
