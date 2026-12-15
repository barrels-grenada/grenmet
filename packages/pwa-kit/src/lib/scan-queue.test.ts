import { describe, expect, it } from "vitest";
import { createScanQueue, MAX_QUEUED_SCANS } from "./scan-queue";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

describe("scan queue", () => {
  it("survives a reload: a new queue on the same storage sees the scans", () => {
    const storage = memoryStorage();
    const first = createScanQueue({ jobId: "job-1", storage });
    first.add({ code: "ABCDEFGHJK", scannedAt: "2026-12-15T10:00:00Z" });
    first.add({ code: "BCDEFGHJKM", scannedAt: "2026-12-15T10:01:00Z" });
    const second = createScanQueue({ jobId: "job-1", storage });
    expect(second.list().map((s) => s.code)).toEqual([
      "ABCDEFGHJK",
      "BCDEFGHJKM",
    ]);
    expect(second.has("ABCDEFGHJK")).toBe(true);
  });

  it("keeps each job apart and removes only what was sent", () => {
    const storage = memoryStorage();
    const a = createScanQueue({ jobId: "job-a", storage });
    const b = createScanQueue({ jobId: "job-b", storage });
    const entry = a.add({
      code: "ABCDEFGHJK",
      scannedAt: "2026-12-15T10:00:00Z",
    });
    b.add({ code: "BCDEFGHJKM", scannedAt: "2026-12-15T10:00:00Z" });
    a.remove([entry?.ref ?? ""]);
    expect(a.list()).toHaveLength(0);
    expect(b.list()).toHaveLength(1);
    expect(createScanQueue({ jobId: "job-a", storage }).list()).toHaveLength(0);
  });

  it("starts empty on damaged or foreign stored data", () => {
    const storage = memoryStorage();
    storage.setItem("pwa-kit.scans.job-1", "{not json");
    expect(createScanQueue({ jobId: "job-1", storage }).list()).toEqual([]);
    storage.setItem(
      "pwa-kit.scans.job-1",
      JSON.stringify([
        { code: 5 },
        { code: "ABCDEFGHJK", scannedAt: "x", ref: "r" },
      ])
    );
    expect(createScanQueue({ jobId: "job-1", storage }).list()).toHaveLength(1);
  });

  it("keeps working in memory when storage refuses writes", () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => undefined,
    };
    const queue = createScanQueue({ jobId: "job-1", storage });
    queue.add({ code: "ABCDEFGHJK", scannedAt: "2026-12-15T10:00:00Z" });
    expect(queue.has("ABCDEFGHJK")).toBe(true);
  });

  it("refuses to grow past its cap, saying so", () => {
    const queue = createScanQueue({ jobId: "job-1", storage: memoryStorage() });
    for (let i = 0; i < MAX_QUEUED_SCANS; i++) {
      queue.add({ code: `C${i}`, scannedAt: "2026-12-15T10:00:00Z" });
    }
    expect(queue.isFull()).toBe(true);
    expect(
      queue.add({ code: "EXTRA", scannedAt: "2026-12-15T10:00:00Z" })
    ).toBeNull();
  });
});

describe("scan queue clear and tabs", () => {
  it("clear empties memory and storage, so a reload sees nothing", () => {
    const storage = memoryStorage();
    const queue = createScanQueue({ jobId: "job-1", storage });
    queue.add({ code: "ABCDEFGHJK", scannedAt: "2026-12-15T10:00:00Z" });
    queue.clear();
    expect(queue.list()).toEqual([]);
    expect(storage.getItem("pwa-kit.scans.job-1")).toBeNull();
    expect(createScanQueue({ jobId: "job-1", storage }).list()).toEqual([]);
  });

  it("two tabs on one storage keep each other's scans", () => {
    const storage = memoryStorage();
    const tabA = createScanQueue({ jobId: "job-1", storage });
    const tabB = createScanQueue({ jobId: "job-1", storage });
    tabA.add({ code: "ABCDEFGHJK", scannedAt: "2026-12-15T10:00:00Z" });
    tabB.add({ code: "BCDEFGHJKM", scannedAt: "2026-12-15T10:01:00Z" });
    tabA.add({ code: "CDEFGHJKMN", scannedAt: "2026-12-15T10:02:00Z" });
    const codes = ["ABCDEFGHJK", "BCDEFGHJKM", "CDEFGHJKMN"];
    expect(tabA.list().map((s) => s.code)).toEqual(codes);
    expect(tabB.list().map((s) => s.code)).toEqual(codes);
    expect(tabB.has("ABCDEFGHJK")).toBe(true);
  });

  it("a tab that removes sent scans does not drop another tab's scans", () => {
    const storage = memoryStorage();
    const tabA = createScanQueue({ jobId: "job-1", storage });
    const tabB = createScanQueue({ jobId: "job-1", storage });
    const sent = tabA.add({ code: "ABCDEFGHJK", scannedAt: "t1" });
    tabB.add({ code: "BCDEFGHJKM", scannedAt: "t2" });
    tabA.remove([sent?.ref ?? ""]);
    expect(tabB.list().map((s) => s.code)).toEqual(["BCDEFGHJKM"]);
  });

  it("keeps working in memory when storage cannot be used", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    const queue = createScanQueue({
      jobId: "job-1",
      storage: { getItem: blocked, setItem: blocked, removeItem: blocked },
    });
    queue.add({ code: "ABCDEFGHJK", scannedAt: "t1" });
    expect(queue.list()).toHaveLength(1);
    queue.clear();
    expect(queue.list()).toEqual([]);
  });
});
