// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { OutboxStore, QueuedPunch, SendResult } from "./punch-outbox";
import {
  clearAllPunchOutboxes,
  createPunchOutbox,
  FUTURE_PUNCH_MAX_MS,
  localStorageOutboxStore,
  PENDING_PUNCH_MAX_AGE_MS,
  PUNCH_SEND_LEASE_MS,
  REJECTED_PUNCH_MAX_AGE_MS,
} from "./punch-outbox";

function memoryStore(initial: QueuedPunch[] = []): OutboxStore & {
  saved: QueuedPunch[];
} {
  const store = {
    saved: initial,
    load: () => store.saved,
    save: (p: QueuedPunch[]) => {
      store.saved = p;
    },
  };
  return store;
}

function setup(send: (p: QueuedPunch) => Promise<SendResult>, online = false) {
  const state = { online };
  let n = 0;
  const store = memoryStore();
  const outbox = createPunchOutbox({
    ownerId: "user-a",
    store,
    send: vi.fn(send),
    now: () => new Date("2026-12-10T08:00:00.000Z"),
    newKey: () => `punch-key-${++n}`,
    isOnline: () => state.online,
  });
  return { state, store, outbox };
}

describe("punch outbox", () => {
  it("keeps an offline punch with key, device time and accuracy, and sends nothing", async () => {
    const { outbox, store } = setup(async () => ({ outcome: "sent" }));
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 12 });
    expect(store.saved).toEqual([
      {
        key: "punch-key-1",
        token: "site-token-01",
        deviceTime: "2026-12-10T08:00:00.000Z",
        storedAt: "2026-12-10T08:00:00.000Z",
        accuracyMeters: 12,
        ownerId: "user-a",
        status: "pending",
      },
    ]);
  });

  it("sends an offline punch exactly once when the phone reconnects", async () => {
    const send = vi.fn(
      async (_p: QueuedPunch): Promise<SendResult> => ({
        outcome: "sent",
      })
    );
    const state = { online: false };
    const store = memoryStore();
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store,
      send,
      newKey: () => "punch-key-1",
      isOnline: () => state.online,
    });
    const stop = outbox.start();
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: null });
    expect(send).not.toHaveBeenCalled();

    state.online = true;
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    await outbox.flush();
    await outbox.flush();
    window.dispatchEvent(new Event("online"));
    await outbox.flush();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].key).toBe("punch-key-1");
    expect(store.saved).toEqual([]);
    stop();
  });

  it("does not send twice when flushes overlap", async () => {
    let release: (r: SendResult) => void = () => undefined;
    const { outbox, state } = setup(
      () =>
        new Promise<SendResult>((resolve) => {
          release = resolve;
        }),
      true
    );
    const first = outbox.enqueue({ token: "site-token-01", accuracyMeters: 5 });
    const second = outbox.flush();
    release({ outcome: "sent" });
    await Promise.all([first, second]);
    expect(outbox.list()).toEqual([]);
    expect(state.online).toBe(true);
  });

  it("keeps the punch and retries later when the send fails or the server cannot decide", async () => {
    const answers: Array<SendResult | Error> = [
      new Error("network"),
      { outcome: "retry" },
      { outcome: "sent" },
    ];
    const send = vi.fn(() => {
      const a = answers.shift();
      if (a instanceof Error) {
        return Promise.reject(a);
      }
      return Promise.resolve(a ?? { outcome: "sent" as const });
    });
    const { outbox } = setup(send, true);
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 5 });
    expect(outbox.list()).toHaveLength(1);
    await outbox.flush();
    expect(outbox.list()).toHaveLength(1);
    await outbox.flush();
    expect(outbox.list()).toEqual([]);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("treats a duplicate answer as sent", async () => {
    const { outbox } = setup(async () => ({ outcome: "duplicate" }), true);
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 5 });
    expect(outbox.list()).toEqual([]);
  });

  it("keeps a refused punch as rejected, never retries it, and lets it be dismissed", async () => {
    const send = vi.fn(
      async (): Promise<SendResult> => ({
        outcome: "rejected",
        code: "no_shift",
      })
    );
    const { outbox } = setup(send, true);
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 5 });
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(outbox.list()[0]).toMatchObject({
      status: "rejected",
      rejectCode: "no_shift",
      token: "",
    });
    outbox.dismiss("punch-key-1");
    expect(outbox.list()).toEqual([]);
  });

  it("sends pending punches in the order they were made", async () => {
    const order: string[] = [];
    const { outbox, state } = setup((p) => {
      order.push(p.key);
      return Promise.resolve({ outcome: "sent" });
    });
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 1 });
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 2 });
    state.online = true;
    await outbox.flush();
    expect(order).toEqual(["punch-key-1", "punch-key-2"]);
  });

  it("survives a reload: a new outbox on the same store replays the punch once", async () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
    };
    const first = createPunchOutbox({
      ownerId: "user-a",
      store: localStorageOutboxStore("user-a", storage),
      send: async () => ({ outcome: "sent" }),
      isOnline: () => false,
    });
    await first.enqueue({ token: "site-token-01", accuracyMeters: 3 });

    const send = vi.fn(async (): Promise<SendResult> => ({ outcome: "sent" }));
    const second = createPunchOutbox({
      ownerId: "user-a",
      store: localStorageOutboxStore("user-a", storage),
      send,
      isOnline: () => true,
    });
    await second.flush();
    await second.flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("ignores damaged stored data", () => {
    const store = localStorageOutboxStore("user-a", {
      getItem: () => '[{"key":1},"x"]',
      setItem: () => undefined,
    });
    expect(store.load()).toEqual([]);
  });

  it("never sends one person's punch under another person", async () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
    };
    const a = createPunchOutbox({
      ownerId: "user-a",
      store: localStorageOutboxStore("user-a", storage),
      send: () => Promise.resolve({ outcome: "sent" }),
      isOnline: () => false,
    });
    await a.enqueue({ token: "site-token-01", accuracyMeters: 3 });

    const send = vi.fn(
      (): Promise<SendResult> => Promise.resolve({ outcome: "sent" })
    );
    // B signs in and, by a bug or a shared key, reads A's stored list.
    const b = createPunchOutbox({
      ownerId: "user-b",
      store: localStorageOutboxStore("user-a", storage),
      send,
      isOnline: () => true,
    });
    await b.flush();
    expect(send).not.toHaveBeenCalled();
    expect(b.list()).toEqual([]);
  });

  it("clear removes this person's queue, and clearAllPunchOutboxes removes every queue", async () => {
    const backing = new Map<string, string>([["other", "keep"]]);
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
      removeItem: (k: string) => void backing.delete(k),
      key: (i: number) => [...backing.keys()][i] ?? null,
      get length() {
        return backing.size;
      },
    };
    const mk = (id: string) =>
      createPunchOutbox({
        ownerId: id,
        store: localStorageOutboxStore(id, storage),
        send: () => Promise.resolve({ outcome: "sent" }),
        isOnline: () => false,
      });
    const a = mk("user-a");
    await a.enqueue({ token: "site-token-01", accuracyMeters: 3 });
    await mk("user-b").enqueue({ token: "site-token-01", accuracyMeters: 3 });
    a.clear();
    expect(a.list()).toEqual([]);
    expect(mk("user-a").list()).toEqual([]);
    expect(mk("user-b").list()).toHaveLength(1);
    clearAllPunchOutboxes(storage);
    expect(mk("user-b").list()).toEqual([]);
    expect(backing.get("other")).toBe("keep");
  });

  it("drops pending punches after 12 hours and refused ones after 24", async () => {
    const clock = { t: new Date("2026-12-10T08:00:00.000Z") };
    const store = memoryStore();
    const mk = () =>
      createPunchOutbox({
        ownerId: "user-a",
        store,
        send: () => Promise.resolve({ outcome: "rejected", code: "no_shift" }),
        now: () => clock.t,
        isOnline: () => false,
      });
    const outbox = mk();
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 1 });
    clock.t = new Date(clock.t.getTime() + PENDING_PUNCH_MAX_AGE_MS - 1);
    expect(mk().list()).toHaveLength(1);
    clock.t = new Date(clock.t.getTime() + 2);
    expect(mk().list()).toEqual([]);

    // A refused punch lasts 24 hours.
    clock.t = new Date("2026-12-10T08:00:00.000Z");
    store.saved = [
      {
        key: "k",
        ownerId: "user-a",
        token: "site-token-01",
        deviceTime: clock.t.toISOString(),
        accuracyMeters: null,
        status: "rejected",
      },
    ];
    clock.t = new Date(clock.t.getTime() + PENDING_PUNCH_MAX_AGE_MS + 1);
    expect(mk().list()).toHaveLength(1);
    clock.t = new Date(clock.t.getTime() + REJECTED_PUNCH_MAX_AGE_MS);
    expect(mk().list()).toEqual([]);
  });

  it("two instances on one store do not overwrite each other's punches", async () => {
    const store = memoryStore();
    const mk = () =>
      createPunchOutbox({
        ownerId: "user-a",
        store,
        send: () => Promise.resolve({ outcome: "sent" }),
        newKey: (() => {
          let n = 0;
          return () => `k-${Math.random()}-${++n}`;
        })(),
        isOnline: () => false,
      });
    const tabOne = mk();
    const tabTwo = mk();
    await tabOne.enqueue({ token: "site-token-01", accuracyMeters: 1 });
    await tabTwo.enqueue({ token: "site-token-01", accuracyMeters: 2 });
    expect(store.saved).toHaveLength(2);
  });

  it("sends a punch queued while an earlier send is in flight", async () => {
    const sent: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let first = true;
    const { state, outbox } = setup(async (p) => {
      if (first) {
        first = false;
        await gate;
      }
      sent.push(p.key);
      return { outcome: "sent" };
    }, true);
    const a = outbox.enqueue({ token: "site-token-01", accuracyMeters: 1 });
    const b = outbox.enqueue({ token: "site-token-01", accuracyMeters: 2 });
    release();
    await Promise.all([a, b]);
    expect(state.online).toBe(true);
    expect(sent).toEqual(["punch-key-1", "punch-key-2"]);
    expect(outbox.list()).toHaveLength(0);
  });

  it("keeps the queue in memory, and sends it, when storage refuses writes", async () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    const sent: string[] = [];
    let online = false;
    let n = 0;
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store: localStorageOutboxStore("user-a", storage),
      send: (p) => {
        sent.push(p.key);
        return Promise.resolve({ outcome: "sent" });
      },
      newKey: () => `mem-key-${++n}`,
      isOnline: () => online,
    });
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 1 });
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 2 });
    expect(outbox.list()).toHaveLength(2);
    online = true;
    await outbox.flush();
    expect(sent).toEqual(["mem-key-1", "mem-key-2"]);
  });

  it("returns to storage after a failed write and drops sent punches from it", () => {
    const backing = new Map<string, string>();
    let failWrites = true;
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (failWrites) {
          throw new Error("quota");
        }
        backing.set(k, v);
      },
    };
    const punch = (key: string): QueuedPunch => ({
      key,
      token: "site-token-01",
      deviceTime: "2026-12-10T08:00:00.000Z",
      accuracyMeters: null,
      ownerId: "user-a",
      status: "pending",
    });
    const stale = JSON.stringify([punch("stale-1"), punch("stale-2")]);
    backing.set("pwa-kit.punches.user-a", stale);
    const store = localStorageOutboxStore("user-a", storage);
    store.save([punch("stale-2")]);
    expect(store.load().map((p) => p.key)).toEqual(["stale-2"]);
    failWrites = false;
    store.save([]);
    expect(backing.get("pwa-kit.punches.user-a")).toBe("[]");
    expect(store.load()).toEqual([]);
  });

  it("clear empties a queue held only in memory after a storage failure", async () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    const send = vi.fn(
      async (_p: QueuedPunch): Promise<SendResult> => ({ outcome: "sent" })
    );
    let online = false;
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store: localStorageOutboxStore("user-a", storage),
      send,
      newKey: () => "mem-key-1",
      isOnline: () => online,
    });
    await outbox.enqueue({ token: "site-token-01", accuracyMeters: 1 });
    clearAllPunchOutboxes({
      length: 0,
      key: () => null,
      removeItem: () => undefined,
    });
    expect(outbox.list()).toHaveLength(1);
    outbox.clear();
    online = true;
    await outbox.flush();
    expect(outbox.list()).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a punch queued in the gap between the last drain check and its finally", async () => {
    for (const ticks of [0, 1, 2, 3, 4, 5, 6, 8]) {
      const sent: string[] = [];
      let n = 0;
      const outbox = createPunchOutbox({
        ownerId: "user-a",
        store: memoryStore(),
        send: (p) => {
          sent.push(p.key);
          return Promise.resolve({ outcome: "sent" });
        },
        newKey: () => `gap-key-${++n}`,
        isOnline: () => true,
      });
      let late = false;
      outbox.subscribe(() => {
        if (late || outbox.list().length > 0) {
          return;
        }
        late = true;
        let p: Promise<unknown> = Promise.resolve();
        for (let i = 0; i < ticks; i += 1) {
          p = p.then(() => undefined);
        }
        p.then(() =>
          outbox.enqueue({ token: "site-token-01", accuracyMeters: 2 })
        );
      });
      await outbox.enqueue({ token: "site-token-01", accuracyMeters: 1 });
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
      }
      expect(sent, `ticks=${ticks}`).toEqual(["gap-key-1", "gap-key-2"]);
    }
  });

  it("rejects an empty or whitespace ownerId", () => {
    for (const bad of ["", "   ", "\t"]) {
      expect(() => localStorageOutboxStore(bad, null)).toThrow();
      expect(() =>
        createPunchOutbox({
          ownerId: bad,
          store: memoryStore(),
          send: async () => ({ outcome: "sent" }),
        })
      ).toThrow();
    }
  });

  it("still sends a punch after the clock is stepped back", async () => {
    let clock = new Date("2026-12-10T08:00:00.000Z");
    const sent: string[] = [];
    const store = memoryStore();
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store,
      now: () => clock,
      newKey: () => "back-1",
      isOnline: () => false,
      send: (p) => {
        sent.push(p.key);
        return Promise.resolve({ outcome: "sent" });
      },
    });
    await outbox.enqueue({ token: "t", accuracyMeters: null });
    expect(store.saved[0]?.storedAt).toBe("2026-12-10T08:00:00.000Z");
    clock = new Date("2026-12-10T05:00:00.000Z");
    const online = createPunchOutbox({
      ownerId: "user-a",
      store,
      now: () => clock,
      isOnline: () => true,
      send: (p) => {
        sent.push(p.key);
        return Promise.resolve({ outcome: "sent" });
      },
    });
    expect(online.list()).toHaveLength(1);
    await online.flush();
    expect(sent).toEqual(["back-1"]);
  });

  it("expires by stored-at time, falling back to device time for old entries", () => {
    const now = new Date("2026-12-10T20:00:00.000Z");
    const base = {
      token: "t",
      ownerId: "user-a",
      accuracyMeters: null,
      status: "pending" as const,
    };
    const store = memoryStore([
      { ...base, key: "old", deviceTime: "2026-12-10T01:00:00.000Z" },
      {
        ...base,
        key: "recent-store",
        deviceTime: "2026-12-10T01:00:00.000Z",
        storedAt: "2026-12-10T19:00:00.000Z",
      },
    ]);
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store,
      now: () => now,
      send: async () => ({ outcome: "sent" }),
    });
    expect(outbox.list().map((p) => p.key)).toEqual(["recent-store"]);
  });

  it("sends after a dead tab's lease ends, with no new event", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-10T08:00:00.000Z"));
      const store = memoryStore([
        {
          key: "stale-1",
          token: "t",
          ownerId: "user-a",
          deviceTime: "2026-12-10T08:00:00.000Z",
          accuracyMeters: null,
          status: "pending",
          sendingSince: "2026-12-10T08:00:00.000Z",
        },
      ]);
      const send = vi.fn(
        async (): Promise<SendResult> => ({ outcome: "sent" })
      );
      const outbox = createPunchOutbox({
        ownerId: "user-a",
        store,
        isOnline: () => true,
        send,
      });
      const stop = outbox.start(new EventTarget() as unknown as Window);
      await vi.advanceTimersByTimeAsync(PUNCH_SEND_LEASE_MS - 1000);
      expect(send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(store.saved).toEqual([]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stop cancels the pending lease wake-up", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-10T08:00:00.000Z"));
      const store = memoryStore([
        {
          key: "stale-2",
          token: "t",
          ownerId: "user-a",
          deviceTime: "2026-12-10T08:00:00.000Z",
          accuracyMeters: null,
          status: "pending",
          sendingSince: "2026-12-10T08:00:00.000Z",
        },
      ]);
      const send = vi.fn(
        async (): Promise<SendResult> => ({ outcome: "sent" })
      );
      const outbox = createPunchOutbox({
        ownerId: "user-a",
        store,
        isOnline: () => true,
        send,
      });
      const stop = outbox.start(new EventTarget() as unknown as Window);
      await vi.advanceTimersByTimeAsync(10);
      stop();
      await vi.advanceTimersByTimeAsync(PUNCH_SEND_LEASE_MS * 2);
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("two tabs on one store send a punch once, and the lease expires", async () => {
    let clock = new Date("2026-12-10T08:00:00.000Z");
    const store = memoryStore([
      {
        key: "shared-1",
        token: "t",
        ownerId: "user-a",
        deviceTime: clock.toISOString(),
        accuracyMeters: null,
        status: "pending",
      },
    ]);
    let release: (r: SendResult) => void = () => undefined;
    const sendA = vi.fn(
      () =>
        new Promise<SendResult>((resolve) => {
          release = resolve;
        })
    );
    const sendB = vi.fn(async (): Promise<SendResult> => ({ outcome: "sent" }));
    const common = { store, now: () => clock, isOnline: () => true };
    const tabA = createPunchOutbox({
      ...common,
      ownerId: "user-a",
      send: sendA,
    });
    const tabB = createPunchOutbox({
      ...common,
      ownerId: "user-a",
      send: sendB,
    });
    const runA = tabA.flush();
    await tabB.flush();
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).not.toHaveBeenCalled();
    // Tab A crashed without answering: after the lease, tab B may send.
    clock = new Date(clock.getTime() + PUNCH_SEND_LEASE_MS + 1);
    await tabB.flush();
    expect(sendB).toHaveBeenCalledTimes(1);
    release({ outcome: "sent" });
    await runA;
    expect(store.saved).toEqual([]);
  });

  it("releases the in-flight mark when the send must be retried", async () => {
    const { state, store, outbox } = setup(async () => ({ outcome: "retry" }));
    await outbox.enqueue({ token: "t", accuracyMeters: null });
    state.online = true;
    await outbox.flush();
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]).not.toHaveProperty("sendingSince");
  });

  it("drops a punch stored more than a day ahead, keeps a nearer future one", () => {
    const now = new Date("2026-12-10T08:00:00.000Z");
    const make = (key: string, offsetMs: number): QueuedPunch => ({
      key,
      token: "t",
      ownerId: "user-a",
      deviceTime: now.toISOString(),
      storedAt: new Date(now.getTime() + offsetMs).toISOString(),
      accuracyMeters: null,
      status: "pending",
    });
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store: memoryStore([
        make("far", FUTURE_PUNCH_MAX_MS + 1000),
        make("near", 3 * 60 * 60 * 1000),
      ]),
      now: () => now,
      send: () => Promise.resolve({ outcome: "sent" }),
    });
    expect(outbox.list().map((p) => p.key)).toEqual(["near"]);
  });

  it("sends nothing more once stop runs during an in-flight send", async () => {
    const at = "2026-12-10T08:00:00.000Z";
    const base = {
      token: "t",
      ownerId: "user-a",
      deviceTime: at,
      accuracyMeters: null,
      status: "pending" as const,
    };
    const store = memoryStore([
      { ...base, key: "first" },
      { ...base, key: "second" },
    ]);
    let finish: (r: SendResult) => void = () => undefined;
    const send = vi.fn(
      () =>
        new Promise<SendResult>((resolve) => {
          finish = resolve;
        })
    );
    const outbox = createPunchOutbox({
      ownerId: "user-a",
      store,
      now: () => new Date(at),
      isOnline: () => true,
      send,
    });
    const stop = outbox.start(new EventTarget() as unknown as Window);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    stop();
    finish({ outcome: "sent" });
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.saved.map((p) => p.key)).toEqual(["second"]);
  });

  it("arms no wake-up when stop runs during an in-flight send", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-10T08:00:00.000Z"));
      const at = "2026-12-10T08:00:00.000Z";
      const base = {
        token: "t",
        ownerId: "user-a",
        deviceTime: at,
        accuracyMeters: null,
        status: "pending" as const,
      };
      const store = memoryStore([
        { ...base, key: "first" },
        { ...base, key: "leased", sendingSince: at },
      ]);
      let finish: (r: SendResult) => void = () => undefined;
      const send = vi.fn(
        () =>
          new Promise<SendResult>((resolve) => {
            finish = resolve;
          })
      );
      const outbox = createPunchOutbox({
        ownerId: "user-a",
        store,
        isOnline: () => true,
        send,
      });
      const stop = outbox.start(new EventTarget() as unknown as Window);
      await vi.advanceTimersByTimeAsync(10);
      stop();
      finish({ outcome: "sent" });
      await vi.advanceTimersByTimeAsync(PUNCH_SEND_LEASE_MS * 2);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
