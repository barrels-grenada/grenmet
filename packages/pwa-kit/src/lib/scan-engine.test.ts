import { describe, expect, it } from "vitest";
import type { ScanResult } from "./scan-engine";
import { createScanEngine } from "./scan-engine";
import { createScanQueue } from "./scan-queue";
import type { ScanTokenFormat } from "./scan-token";
import { signScanToken } from "./scan-token";

const format: ScanTokenFormat = {
  prefix: "BT1",
  purpose: "events-ticket",
  tagBytes: 12,
};
const key = new TextEncoder().encode("scan-test-signing-key-0001");

function storage() {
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

const list: Record<string, { jobId: string; seenAt?: string | null }> = {
  ABCDEFGHJK: { jobId: "job-1" },
  BCDEFGHJKM: { jobId: "job-1", seenAt: "2026-12-15T09:00:00Z" },
  CDEFGHJKMN: { jobId: "job-2" },
};

function make(store = storage()) {
  const queue = createScanQueue({ jobId: "job-1", storage: store });
  const engine = createScanEngine({
    jobId: "job-1",
    format,
    key,
    lookup: (code) => list[code] ?? null,
    queue,
    now: () => new Date("2026-12-15T10:00:00Z"),
  });
  return { engine, queue, store };
}

async function scan(engine: ReturnType<typeof make>["engine"], code: string) {
  return await engine.scan(await signScanToken(format, key, code));
}

describe("scan engine results", () => {
  it("valid: a signed token on this job, queued once", async () => {
    const { engine, queue } = make();
    const result = await scan(engine, "ABCDEFGHJK");
    expect(result).toMatchObject({ kind: "valid", code: "ABCDEFGHJK" });
    expect(queue.list()).toHaveLength(1);
  });

  it("already seen: the same code again on this device", async () => {
    const { engine, queue } = make();
    await scan(engine, "ABCDEFGHJK");
    const again = await scan(engine, "ABCDEFGHJK");
    expect(again.kind).toBe("already-seen");
    expect(queue.list()).toHaveLength(1);
  });

  it("already seen: the list says it was used before", async () => {
    const { engine, queue } = make();
    const result = await scan(engine, "BCDEFGHJKM");
    expect(result).toMatchObject({
      kind: "already-seen",
      seenAt: "2026-12-15T09:00:00Z",
    });
    expect(queue.list()).toHaveLength(0);
  });

  it("already seen after a reload", async () => {
    const first = make();
    await scan(first.engine, "ABCDEFGHJK");
    const second = make(first.store);
    expect((await scan(second.engine, "ABCDEFGHJK")).kind).toBe("already-seen");
  });

  it("wrong job: a real code that belongs to another job", async () => {
    const { engine, queue } = make();
    expect((await scan(engine, "CDEFGHJKMN")).kind).toBe("wrong-job");
    expect(queue.list()).toHaveLength(0);
  });

  it("unknown: forged, malformed or not on the list, never queued", async () => {
    const { engine, queue } = make();
    const results: ScanResult[] = [
      await scan(engine, "DEFGHJKMNP"),
      await engine.scan("BT1.ABCDEFGHJK.AAAAAAAAAAAAAAAA"),
      await engine.scan("https://example.com/poster"),
      await engine.scan("   "),
    ];
    expect(results.map((r) => r.kind)).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "unknown",
    ]);
    expect(queue.list()).toHaveLength(0);
  });

  it("results carry no ticket holder data and no raw scanned value", async () => {
    const { engine } = make();
    const result = await scan(engine, "ABCDEFGHJK");
    expect(Object.keys(result).sort()).toEqual(["code", "kind", "scannedAt"]);
  });
});
