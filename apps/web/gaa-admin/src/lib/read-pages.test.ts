import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_PAGES, PAGE_SIZE, readAllPages, readPages } from "./read-pages";

const rows = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ id: `${from + i}` }));

/** A list of `count` rows, served by page; records what was asked. */
function server(count: number, fail: number[] = []) {
  const seen = { pages: [] as number[], running: 0, most: 0 };
  async function read(page: number, size: number) {
    seen.pages.push(page);
    seen.running += 1;
    seen.most = Math.max(seen.most, seen.running);
    await Promise.resolve();
    seen.running -= 1;
    if (fail.includes(page))
      throw Object.assign(new Error("x"), { status: 503 });
    const from = (page - 1) * size + 1;
    return { count, data: rows(from, Math.min(page * size, count)) };
  }
  return { read, seen };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("readPages", () => {
  it("waits half a second before it tries a page again", async () => {
    vi.useFakeTimers();
    const { read, seen } = server(1, [1]);
    const result = readPages(read).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(499);
    expect(seen.pages).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.pages).toEqual([1, 1]);
    await expect(result).resolves.toBe("x");
  });

  it("reads every page, a few at a time, in order", async () => {
    const { read, seen } = server(1001);
    const result = await readPages(read);
    expect(result).toEqual({ gap: null, items: rows(1, 1001), total: 1001 });
    expect(seen.pages).toHaveLength(11);
    expect(seen.most).toBe(4);
  });

  it("retries only the failed page and never retries a refusal", async () => {
    const { read } = server(101);
    const pages: number[] = [];
    function failOnce(status: number) {
      pages.length = 0;
      return readPages((page, size) => {
        pages.push(page);
        if (page === 2 && pages.length === 2) {
          throw Object.assign(new Error("failed"), { status });
        }
        return read(page, size);
      });
    }
    await expect(failOnce(503)).resolves.toEqual({
      gap: null,
      items: rows(1, 101),
      total: 101,
    });
    expect(pages).toEqual([1, 2, 2]);
    for (const status of [401, 403]) {
      await expect(failOnce(status)).rejects.toMatchObject({ status });
      expect(pages).toEqual([1, 2]);
    }
  });

  it("does not try a page again when another one was refused meanwhile", async () => {
    vi.useFakeTimers();
    const seen: number[] = [];
    const result = readPages((page) => {
      seen.push(page);
      if (page === 1) {
        return Promise.resolve({ count: 301, data: rows(1, 100) });
      }
      // Page 4 fails after the refusal of page 3: that does not undo it.
      const status = page === 3 ? 403 : 503;
      return Promise.reject(Object.assign(new Error("x"), { status }));
    });
    await expect(result).rejects.toMatchObject({ status: 403 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  it("keeps what it has and says a later page failed", async () => {
    const { read, seen } = server(101, [2]);
    const result = await readPages(read);
    expect(seen.pages).toEqual([1, 2, 2]);
    expect(result).toEqual({ gap: "failed", items: rows(1, 100), total: 101 });
    await expect(readAllPages(server(101, [2]).read)).rejects.toThrow("failed");
  });

  it("throws when page 1 fails or any page is refused", async () => {
    await expect(readPages(server(101, [1]).read)).rejects.toThrow("x");
    const read = server(101).read;
    await expect(
      readPages((page, size) =>
        page === 1
          ? read(page, size)
          : Promise.reject(Object.assign(new Error("no"), { status: 403 }))
      )
    ).rejects.toThrow("no");
  });

  it("stops at the maximum and says so", async () => {
    const { read, seen } = server(PAGE_SIZE * MAX_PAGES + 1);
    const result = await readPages(read);
    expect(result.gap).toBe("capped");
    expect(seen.pages).toHaveLength(MAX_PAGES);
  });

  it.each([
    // Added before page 2 was read: row 100 comes twice.
    ["added", 102, rows(100, 101), 101],
    // Removed: page 2 is empty and row 101 moved up unseen.
    ["removed", 100, [], 100],
  ])("keeps each row once when one is %s between reads", async (...args) => {
    const [, count, second, kept] = args;
    const result = await readPages((page) =>
      Promise.resolve(
        page === 1
          ? { count: 101, data: rows(1, 100) }
          : { count, data: second }
      )
    );
    expect(result.items).toHaveLength(kept);
    expect(result.gap).toBe("changed");
  });
});
