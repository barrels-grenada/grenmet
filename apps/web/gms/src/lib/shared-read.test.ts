// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ONE_WARNING, SHARED_FOR_MS, sharedRead } from "@/lib/shared-read";

const worker = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/runtime", () => ({ isCloudflareWorker: () => worker.value }));

const START = Date.parse("2027-02-02T12:00:00Z");
const good = { isGood: () => true };

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  worker.value = false;
});
afterEach(() => vi.useRealTimers());

function counter() {
  let calls = 0;
  return vi.fn(() => {
    calls += 1;
    return Promise.resolve(calls);
  });
}

describe("sharedRead", () => {
  it("gives visitors of the same seconds one answer, then reads again", async () => {
    const read = counter();
    const many = await Promise.all(
      Array.from({ length: 50 }, () => sharedRead("k", read, good))
    );
    expect(new Set(many)).toEqual(new Set([1]));
    vi.setSystemTime(START + SHARED_FOR_MS - 1);
    expect(await sharedRead("k", read, good)).toBe(1);
    vi.setSystemTime(START + SHARED_FOR_MS);
    expect(await sharedRead("k", read, good)).toBe(2);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stays within 15 seconds together with the API's own 5 seconds", () => {
    expect(SHARED_FOR_MS + 5000).toBeLessThanOrEqual(15_000);
  });

  it("counts the time from the start of a slow read", async () => {
    const slow = vi.fn(
      () => new Promise((resolve) => setTimeout(resolve, 4000, "old"))
    );
    const first = sharedRead("k", slow, good);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await first).toBe("old");
    vi.setSystemTime(START + SHARED_FOR_MS);
    const read = counter();
    expect(await sharedRead("k", read, good)).toBe(1);
  });

  it("shares a failure for two seconds and never puts an older answer in its place", async () => {
    const answers = ["ok", "down", "ok again"];
    const read = vi.fn(async () => answers.shift());
    const options = { isGood: (value?: string) => value !== "down" };
    expect(await sharedRead("k", read, options)).toBe("ok");
    vi.setSystemTime(START + SHARED_FOR_MS);
    expect(await sharedRead("k", read, options)).toBe("down");
    vi.setSystemTime(START + SHARED_FOR_MS + 1999);
    expect(await sharedRead("k", read, options)).toBe("down");
    vi.setSystemTime(START + SHARED_FOR_MS + 2000);
    expect(await sharedRead("k", read, options)).toBe("ok again");
  });

  it("passes a rejection on and reads again", async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue("ok");
    await expect(sharedRead("k", read, good)).rejects.toThrow("down");
    expect(await sharedRead("k", read, good)).toBe("ok");
  });

  it("stops sharing at the moment the answer stops being true", async () => {
    const read = counter();
    const options = { ...good, changesAt: () => START + 3000 };
    await sharedRead("k", read, options);
    vi.setSystemTime(START + 2999);
    expect(await sharedRead("k", read, options)).toBe(1);
    vi.setSystemTime(START + 3000);
    expect(await sharedRead("k", read, options)).toBe(2);
  });

  it("keeps different questions apart and the store small", async () => {
    const read = counter();
    await sharedRead("first", read, good);
    for (let index = 0; index < 200; index += 1)
      await sharedRead(`other-${index}`, async () => index, good);
    expect(await sharedRead("other-7", read, good)).toBe(7);
    expect(await sharedRead("first", read, good)).toBe(2);
  });

  it("never lets made-up warnings push out the shared answers", async () => {
    const read = counter();
    await sharedRead("cap:warnings", read, good);
    for (let index = 0; index < 300; index += 1)
      await sharedRead(`${ONE_WARNING}${index}`, async () => index, good);
    expect(await sharedRead("cap:warnings", read, good)).toBe(1);
  });

  it("gives up made-up warnings before a real one", async () => {
    const read = counter();
    await sharedRead(`${ONE_WARNING}real`, read, good);
    const missing = { isGood: () => false };
    for (let index = 0; index < 300; index += 1)
      await sharedRead(
        `${ONE_WARNING}made-up-${index}`,
        async () => 0,
        missing
      );
    expect(await sharedRead(`${ONE_WARNING}real`, read, good)).toBe(1);
  });

  it("shares nothing between requests of a Cloudflare Worker", async () => {
    worker.value = true;
    const read = counter();
    await sharedRead("k", read, good);
    expect(await sharedRead("k", read, good)).toBe(2);
  });
});
