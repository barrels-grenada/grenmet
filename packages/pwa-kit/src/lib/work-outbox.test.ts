import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkJob, WorkResult, WorkStore } from "./work-outbox";
import {
  createWorkOutbox,
  isWorkJobExpired,
  PENDING_WORK_MAX_AGE_MS,
  webStorageWorkStore,
} from "./work-outbox";

interface Payload {
  step: number;
}
const isPayload = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && "step" in value;

function memoryStore(): WorkStore<Payload> & {
  saved: () => WorkJob<Payload>[];
} {
  let jobs: WorkJob<Payload>[] = [];
  return {
    load: () => jobs,
    save: (next) => {
      jobs = next;
    },
    saved: () => jobs,
  };
}

function make(
  send: (
    job: WorkJob<Payload>
  ) => WorkResult<Payload> | Promise<WorkResult<Payload>>,
  extra: { online?: () => boolean; now?: () => Date } = {}
) {
  let n = 0;
  const store = memoryStore();
  const outbox = createWorkOutbox<Payload>({
    isOnline: extra.online ?? (() => true),
    newKey: () => `job-key-000${++n}`,
    now: extra.now,
    ownerId: "user-1",
    send: async (job) => await send(job),
    store,
  });
  return { outbox, store };
}

describe("work outbox", () => {
  it("keeps a job offline and sends it once on reconnect", async () => {
    let online = false;
    const send = vi.fn(async () => ({ outcome: "sent" }) as const);
    const { outbox } = make(send, { online: () => online });
    await outbox.enqueue("visit", { step: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(outbox.list()).toHaveLength(1);
    online = true;
    await outbox.flush();
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(outbox.list()).toEqual([]);
  });

  it("sends in order and stops at the first job it cannot decide", async () => {
    const seen: string[] = [];
    let fail = true;
    const { outbox } = make((job) => {
      seen.push(job.key);
      return fail && job.key === "job-key-0001"
        ? { outcome: "retry" }
        : { outcome: "sent" };
    });
    await outbox.enqueue("visit", { step: 0 });
    await outbox.enqueue("problem", { step: 0 });
    // The second job was not sent while the first could not be decided.
    expect(seen).not.toContain("job-key-0002");
    fail = false;
    await outbox.flush();
    expect(seen.at(-2)).toBe("job-key-0001");
    expect(seen.at(-1)).toBe("job-key-0002");
    expect(outbox.list()).toEqual([]);
  });

  it("remembers progress a retry reports and treats a throw as retry", async () => {
    let calls = 0;
    const { outbox } = make((job) => {
      calls += 1;
      if (calls === 1) {
        return { outcome: "retry", payload: { step: 1 } };
      }
      if (calls === 2) {
        throw new Error("offline");
      }
      expect(job.payload.step).toBe(1);
      return { outcome: "sent" };
    });
    await outbox.enqueue("visit", { step: 0 });
    expect(outbox.list()[0]?.payload.step).toBe(1);
    await outbox.flush();
    expect(outbox.list()).toHaveLength(1);
    await outbox.flush();
    expect(outbox.list()).toEqual([]);
  });

  it("keeps a refused job to read, does not resend it, and lets it be dismissed", async () => {
    const send = vi.fn(
      async () => ({ outcome: "rejected", code: "not-on-shift" }) as const
    );
    const { outbox } = make(send);
    await outbox.enqueue("visit", { step: 0 });
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(outbox.list()[0]).toMatchObject({
      rejectCode: "not-on-shift",
      status: "rejected",
    });
    outbox.dismiss("job-key-0001");
    expect(outbox.list()).toEqual([]);
  });

  it("replays on the online event until stopped", async () => {
    let online = false;
    const send = vi.fn(async () => ({ outcome: "sent" }) as const);
    const { outbox } = make(send, { online: () => online });
    await outbox.enqueue("visit", { step: 0 });
    const target = new EventTarget();
    const stop = outbox.start(target);
    online = true;
    target.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    stop();
  });

  it("drops a pending job after twelve hours", async () => {
    let at = new Date("2026-12-11T10:00:00Z");
    const { outbox } = make(() => ({ outcome: "retry" }), {
      now: () => at,
    });
    await outbox.enqueue("visit", { step: 0 });
    at = new Date(at.getTime() + PENDING_WORK_MAX_AGE_MS + 1000);
    await outbox.flush();
    expect(outbox.list()).toEqual([]);
  });

  it("a send in flight when the queue is cleared writes nothing back", async () => {
    let release: (value: WorkResult<Payload>) => void = () => undefined;
    const { outbox, store } = make(
      () =>
        new Promise<WorkResult<Payload>>((resolve) => {
          release = resolve;
        })
    );
    const pending = outbox.enqueue("visit", { step: 0 });
    await Promise.resolve();
    outbox.clear();
    release({ outcome: "retry", payload: { step: 9 } });
    await pending;
    expect(store.saved()).toEqual([]);
  });
});

describe("work outbox: skip and clear", () => {
  it("a skipped job does not hold the jobs behind it, and is tried again next run", async () => {
    const seen: number[] = [];
    const { outbox } = make((job) => {
      seen.push(job.payload.step);
      return job.payload.step === 0
        ? { outcome: "skip", payload: { step: 0 } }
        : { outcome: "sent" };
    });
    await outbox.enqueue("photo", { step: 0 });
    await outbox.enqueue("visit", { step: 1 });
    expect(outbox.list().map((j) => j.payload.step)).toEqual([0]);
    expect(seen).toEqual([0, 0, 1]);
  });

  it("runs again on its own after the wait a skipped job asked for, while started", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const { outbox } = make(() => {
        calls += 1;
        return calls === 1
          ? { outcome: "skip", retryAfterMs: 60_000 }
          : { outcome: "sent" };
      });
      const target = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const stop = outbox.start(target);
      await outbox.enqueue("photo", { step: 0 });
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(calls).toBe(2);
      expect(outbox.list()).toEqual([]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clear() cancels a pending wake", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(
        async () => ({ outcome: "skip", retryAfterMs: 60_000 }) as const
      );
      const { outbox } = make(send);
      const target = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const stop = outbox.start(target);
      await outbox.enqueue("photo", { step: 0 });
      expect(send).toHaveBeenCalledTimes(1);
      outbox.clear();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(send).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the earliest wake wins over a later one", async () => {
    vi.useFakeTimers();
    try {
      const waits = [600_000, 30_000];
      const send = vi.fn(async (job: WorkJob<Payload>) =>
        job.payload.step < 2
          ? ({
              outcome: "skip",
              retryAfterMs: waits[job.payload.step],
            } as const)
          : ({ outcome: "sent" } as const)
      );
      const { outbox } = make(send);
      const target = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const stop = outbox.start(target);
      await outbox.enqueue("photo", { step: 0 });
      await outbox.enqueue("photo", { step: 1 });
      const before = send.mock.calls.length;
      await vi.advanceTimersByTimeAsync(29_000);
      expect(send.mock.calls.length).toBe(before);
      await vi.advanceTimersByTimeAsync(2000);
      expect(send.mock.calls.length).toBeGreaterThan(before);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clamps a wake to between one second and one hour", async () => {
    vi.useFakeTimers();
    try {
      const asks = [0, 10 * 60 * 60 * 1000];
      const send = vi.fn(async () => ({
        outcome: "skip" as const,
        retryAfterMs: asks.shift() ?? 10 * 60 * 60 * 1000,
      }));
      const { outbox } = make(send);
      const target = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const stop = outbox.start(target);
      await outbox.enqueue("photo", { step: 0 });
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(600);
      expect(send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(59 * 60 * 1000);
      expect(send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
      expect(send).toHaveBeenCalledTimes(3);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sets no timer when the outbox is not started or was stopped", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(
        async () => ({ outcome: "skip", retryAfterMs: 1000 }) as const
      );
      const { outbox } = make(send);
      await outbox.enqueue("photo", { step: 0 });
      await vi.advanceTimersByTimeAsync(5000);
      expect(send).toHaveBeenCalledTimes(1);
      const target = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const stop = outbox.start(target);
      await vi.advanceTimersByTimeAsync(0);
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(send.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a retry still holds the line", async () => {
    const send = vi.fn(async (job: WorkJob<Payload>) =>
      job.payload.step === 0
        ? ({ outcome: "retry" } as const)
        : ({ outcome: "sent" } as const)
    );
    const { outbox } = make(send);
    await outbox.enqueue("visit", { step: 0 });
    await outbox.enqueue("visit", { step: 1 });
    expect(outbox.list()).toHaveLength(2);
  });

  it("a retry that asks for a wait is tried again by itself, before the jobs behind it", async () => {
    vi.useFakeTimers();
    try {
      let up = false;
      const seen: number[] = [];
      const send = vi.fn((job: WorkJob<Payload>) => {
        if (!up) {
          return Promise.resolve({
            outcome: "retry",
            retryAfterMs: 5000,
          } as const);
        }
        seen.push(job.payload.step);
        return Promise.resolve({ outcome: "sent" } as const);
      });
      const { outbox } = make(send);
      const stop = outbox.start({
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      await outbox.enqueue("visit", { step: 0 });
      await outbox.enqueue("visit", { step: 1 });
      expect(outbox.list()).toHaveLength(2);
      up = true;
      await vi.advanceTimersByTimeAsync(5000);
      expect(seen).toEqual([0, 1]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("an enqueue after clear() writes nothing and is closed", async () => {
    const send = vi.fn(async () => ({ outcome: "sent" }) as const);
    const { outbox, store } = make(send);
    expect(outbox.isClosed()).toBe(false);
    outbox.clear();
    await outbox.enqueue("visit", { step: 0 });
    expect(outbox.isClosed()).toBe(true);
    expect(store.saved()).toEqual([]);
    expect(outbox.list()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("work outbox: close", () => {
  it("keeps what is stored, and sends and adds nothing more", async () => {
    const send = vi.fn(async () => ({ outcome: "retry" }) as const);
    const { outbox, store } = make(send);
    await outbox.enqueue("visit", { step: 0 });
    outbox.close();
    await outbox.enqueue("visit", { step: 1 });
    expect(outbox.isClosed()).toBe(true);
    expect(store.saved().map((job) => job.payload.step)).toEqual([0]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("web storage store", () => {
  it("round-trips, ignores bad entries and falls back to memory", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const store = webStorageWorkStore("k", storage, isPayload);
    const job: WorkJob<Payload> = {
      key: "a",
      kind: "visit",
      ownerId: "u",
      payload: { step: 0 },
      status: "pending",
      storedAt: "2026-12-11T10:00:00Z",
    };
    store.save([job]);
    expect(store.load()).toEqual([job]);
    data.set("k", JSON.stringify([job, { nope: true }, 5]));
    expect(store.load()).toEqual([job]);
    data.set("k", "{not json");
    expect(store.load()).toEqual([]);
    const full = webStorageWorkStore(
      "k",
      {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
      },
      isPayload
    );
    full.save([job]);
    expect(full.load()).toEqual([job]);
  });
});

describe("work outbox of one person in two windows", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a job once, by whichever window comes first", async () => {
    // One holder at a time for each name, as Web Locks do.
    const held = new Map<string, Promise<unknown>>();
    const request = (name: string, task: () => Promise<unknown>) => {
      const mine = (held.get(name) ?? Promise.resolve()).then(task);
      held.set(name, mine);
      return mine;
    };
    vi.stubGlobal("navigator", { locks: { request }, onLine: true });
    let online = false;
    let answer: () => void = () => undefined;
    const send = vi.fn(
      () =>
        new Promise<WorkResult<Payload>>((resolve) => {
          answer = () => resolve({ outcome: "sent" });
        })
    );
    const store = memoryStore();
    const open = () =>
      createWorkOutbox<Payload>({
        isOnline: () => online,
        lockName: "work.user-1",
        ownerId: "user-1",
        send,
        store,
      });
    const first = open();
    await first.enqueue("photo", { step: 0 });
    const second = open();
    online = true;
    const both = [first.flush(), second.flush()];
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(send).toHaveBeenCalledTimes(1);
    answer();
    await Promise.all(both);
    expect(send).toHaveBeenCalledTimes(1);
    expect(second.list()).toEqual([]);
  });
});

describe("work outbox with jobs past their life", () => {
  it("names each dropped job once, on a refresh", async () => {
    let now = new Date("2026-12-10T06:00:00Z");
    const dropped = vi.fn();
    const store = memoryStore();
    const outbox = createWorkOutbox<Payload>({
      isOnline: () => false,
      now: () => now,
      onExpired: dropped,
      ownerId: "user-1",
      send: async () => ({ outcome: "sent" }),
      store,
    });
    const listener = vi.fn();
    outbox.subscribe(listener);
    await outbox.enqueue("visit", { step: 0 }, "old");
    listener.mockClear();
    outbox.refresh();
    expect(listener).not.toHaveBeenCalled();
    now = new Date("2026-12-10T19:00:00Z");
    outbox.refresh();
    outbox.refresh();
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(dropped.mock.calls[0]?.[0]).toMatchObject([{ key: "old" }]);
    expect(outbox.list()).toEqual([]);
    expect(store.saved()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["accepted", { outcome: "sent" }, [], 0],
    ["refused", { code: "no", outcome: "rejected" }, ["rejected"], 0],
    ["undecided", { outcome: "retry", payload: { step: 1 } }, [], 1],
  ] as const)(
    "does not drop a job whose answer is on the way, then %s",
    async (_name, result, left, drops) => {
      let now = new Date("2026-12-10T06:00:00Z");
      let online = false;
      let answer: (value: WorkResult<Payload>) => void = () => undefined;
      const dropped = vi.fn();
      const store = memoryStore();
      const outbox = createWorkOutbox<Payload>({
        isOnline: () => online,
        now: () => now,
        onExpired: dropped,
        ownerId: "user-1",
        send: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
        store,
      });
      await outbox.enqueue("visit", { step: 0 });
      online = true;
      const sent = outbox.flush();
      now = new Date("2026-12-10T19:00:00Z");
      outbox.refresh();
      expect(store.saved()).toHaveLength(1);
      answer(result);
      await sent;
      expect(store.saved().map((job) => job.status)).toEqual(left);
      expect(dropped).toHaveBeenCalledTimes(drops);
    }
  );
});

describe("isWorkJobExpired", () => {
  it("expires pending jobs after 12 hours and refused ones after 24", () => {
    const stored = "2026-12-11T00:00:00Z";
    const at = (hours: number) =>
      new Date(Date.parse(stored) + hours * 3_600_000 + 1000);
    const pending = { status: "pending", storedAt: stored } as const;
    const refused = { status: "rejected", storedAt: stored } as const;
    expect(isWorkJobExpired(pending, at(11))).toBe(false);
    expect(isWorkJobExpired(pending, at(13))).toBe(true);
    expect(isWorkJobExpired(refused, at(13))).toBe(false);
    expect(isWorkJobExpired(refused, at(25))).toBe(true);
    expect(isWorkJobExpired({ ...pending, storedAt: "nope" }, at(0))).toBe(
      true
    );
  });
});
