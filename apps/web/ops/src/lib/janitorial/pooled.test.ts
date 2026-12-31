import { describe, expect, it } from "vitest";
import { pooled } from "./pooled";

describe("pooled", () => {
  it("keeps the order and never has more than the given number at work", async () => {
    let atWork = 0;
    let most = 0;
    const result = await pooled([5, 1, 4, 2, 3], 2, async (value) => {
      atWork += 1;
      most = Math.max(most, atWork);
      await Promise.resolve();
      atWork -= 1;
      return value * 10;
    });
    expect(result).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });

  it("fails as a whole when one read fails", async () => {
    await expect(
      pooled([1, 2, 3], 2, (value) =>
        value === 2 ? Promise.reject(new Error("no")) : Promise.resolve(value)
      )
    ).rejects.toThrow("no");
  });

  it("does nothing for an empty list", async () => {
    expect(await pooled([], 3, () => Promise.resolve(1))).toEqual([]);
  });
});
