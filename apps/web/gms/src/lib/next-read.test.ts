// @vitest-environment node
import { describe, expect, it } from "vitest";
import { nextRead } from "@/lib/next-read";

function manual() {
  const reads: PromiseWithResolvers<string | null>[] = [];
  const ask = nextRead(
    () => {
      const read = Promise.withResolvers<string | null>();
      reads.push(read);
      return read.promise;
    },
    (answer) => answer === null
  );
  return { ask, reads };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("nextRead", () => {
  it("reads at once when nothing is under way, and again afterwards", async () => {
    const { ask, reads } = manual();
    const first = ask();
    expect(reads).toHaveLength(1);
    reads[0]?.resolve("one");
    expect(await first).toBe("one");
    const second = ask();
    expect(reads).toHaveLength(2);
    reads[1]?.resolve("two");
    expect(await second).toBe("two");
  });

  it("never answers with a read that began before the question", async () => {
    const { ask, reads } = manual();
    const first = ask();
    const during = [ask(), ask()];
    expect(reads).toHaveLength(1);
    reads[0]?.resolve("before a cancellation");
    await settle();
    expect(reads).toHaveLength(2);
    const later = ask();
    reads[1]?.resolve("after it");
    await settle();
    reads[2]?.resolve("later still");
    expect(await first).toBe("before a cancellation");
    expect(await Promise.all(during)).toEqual(["after it", "after it"]);
    expect(await later).toBe("later still");
  });

  it("passes a failed read on to those waiting, without a second wait", async () => {
    const { ask, reads } = manual();
    const first = ask();
    const waiter = ask();
    reads[0]?.resolve(null);
    expect(await Promise.all([first, waiter])).toEqual([null, null]);
    expect(reads).toHaveLength(1);
  });

  it("reads again for those waiting when the read under way throws", async () => {
    const { ask, reads } = manual();
    const first = ask().catch(() => "threw");
    const waiter = ask();
    reads[0]?.reject(new Error("broken"));
    await settle();
    reads[1]?.resolve("fine");
    expect(await first).toBe("threw");
    expect(await waiter).toBe("fine");
    expect(ask()).toBeInstanceOf(Promise);
    expect(reads).toHaveLength(3);
  });
});
