import { describe, expect, it, vi } from "vitest";
import type { WorkJob, WorkOutboxOptions, WorkResult } from "./work-outbox";
import {
  createWorkOutbox,
  isWorkJobExpired,
  webStorageWorkStore,
} from "./work-outbox";

// Work that must not be lost without a word: kinds that never expire, storage
// that fails, a session that ends, a sign-out while something waits.

interface Payload {
  step: number;
}
const isPayload = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && "step" in value;

const HOUR = 3_600_000;
const START = Date.parse("2027-01-11T10:00:00Z");
const KEY = "work.user-1";
const SENT = { outcome: "sent" } as const;

/** A phone's storage that can be told to refuse. */
function phone(initial?: WorkJob<Payload>[]) {
  const data = new Map<string, string>();
  if (initial) {
    data.set(KEY, JSON.stringify(initial));
  }
  const broken = { read: false, write: false };
  return {
    broken,
    getItem(key: string) {
      if (broken.read) {
        throw new Error("blocked");
      }
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (broken.write) {
        throw new Error("quota");
      }
      data.set(key, value);
    },
    steps: () =>
      (JSON.parse(data.get(KEY) ?? "[]") as WorkJob<Payload>[]).map(
        (job) => job.payload.step
      ),
  };
}

type Send = (job: WorkJob<Payload>) => WorkResult<Payload>;

let made = 0;

/** One open page of the app: its own store and outbox on the phone's storage. */
function page(
  storage: ReturnType<typeof phone> | null,
  send: Send = () => SENT,
  extra: Partial<WorkOutboxOptions<Payload>> = {}
) {
  const sent: number[] = [];
  const outbox = createWorkOutbox<Payload>({
    isOnline: () => true,
    keepKinds: ["round"],
    newKey: () => `job-key-${++made}`,
    now: () => new Date(START),
    ownerId: "user-1",
    send: (job) => {
      const result = send(job);
      if (result.outcome === "sent") {
        sent.push(job.payload.step);
      }
      return Promise.resolve(result);
    },
    store: webStorageWorkStore(KEY, storage, isPayload),
    ...extra,
  });
  return { outbox, sent };
}

const offline = { isOnline: () => false };
const steps = (jobs: WorkJob<Payload>[]) => jobs.map((job) => job.payload.step);

function job(over: Partial<WorkJob<Payload>> = {}): WorkJob<Payload> {
  return {
    key: `job-key-${++made}`,
    kind: "round",
    ownerId: "user-1",
    payload: { step: 1 },
    status: "pending",
    storedAt: new Date(START).toISOString(),
    ...over,
  };
}

describe("a kind that never expires", () => {
  it("is still there and goes out after thirty days, when other work is gone", async () => {
    const storage = phone();
    const first = page(storage, undefined, offline);
    await first.outbox.enqueue("round", { step: 1 });
    await first.outbox.enqueue("visit", { step: 2 });
    const later = page(storage, undefined, {
      now: () => new Date(START + 30 * 24 * HOUR),
    });
    expect(steps(later.outbox.list())).toEqual([1]);
    await later.outbox.flush();
    expect(later.sent).toEqual([1]);
    expect(storage.steps()).toEqual([]);
  });

  it("stays to be read when it was refused, until the person throws it away", async () => {
    const storage = phone();
    const { outbox } = page(storage, () => ({
      code: "too-late",
      outcome: "rejected",
    }));
    const { key } = await outbox.enqueue("round", { step: 1 });
    const later = page(storage, undefined, {
      now: () => new Date(START + 48 * HOUR),
    });
    expect(later.outbox.list()[0]?.rejectCode).toBe("too-late");
    later.outbox.discard(key);
    expect(storage.steps()).toEqual([]);
  });

  it("is known from the stored job alone, and work stored before keeps its hours", () => {
    const at = new Date(START + 13 * HOUR);
    expect(isWorkJobExpired(job({ keep: "until-decided" }), at)).toBe(false);
    expect(isWorkJobExpired(job(), at)).toBe(true);
  });

  it("can be thrown away while it waits; `dismiss` leaves waiting work alone", async () => {
    const { outbox } = page(phone(), undefined, offline);
    const { key } = await outbox.enqueue("round", { step: 1 });
    outbox.dismiss(key);
    expect(outbox.list()).toHaveLength(1);
    outbox.discard(key);
    expect(outbox.list()).toEqual([]);
  });
});

describe("storage that fails", () => {
  it("says so at once when the phone has none", async () => {
    const { outbox, sent } = page(null);
    expect(outbox.isDurable()).toBe(false);
    await outbox.enqueue("round", { step: 1 });
    expect(sent).toEqual([1]);
  });

  it("says so at opening when it cannot be read, and finds the old work when it can", async () => {
    const storage = phone([job({ payload: { step: 1 } })]);
    storage.broken.read = true;
    const { outbox, sent } = page(storage);
    expect(outbox.isDurable()).toBe(false);
    storage.broken.read = false;
    await outbox.enqueue("round", { step: 2 });
    expect(outbox.isDurable()).toBe(true);
    expect(sent).toEqual([1, 2]);
    expect(storage.steps()).toEqual([]);
  });

  it("says so at the first write that fails, and still sends the work", async () => {
    let online = false;
    const storage = phone();
    const { outbox, sent } = page(storage, undefined, {
      isOnline: () => online,
    });
    expect(outbox.isDurable()).toBe(true);
    const heard = vi.fn();
    outbox.subscribe(() => heard(outbox.isDurable()));
    storage.broken.write = true;
    await outbox.enqueue("round", { step: 1 });
    expect(heard).toHaveBeenLastCalledWith(false);
    expect(steps(outbox.list())).toEqual([1]);
    online = true;
    await outbox.flush();
    expect(sent).toEqual([1]);
  });

  it("keeps on screen what it had when reading fails half-way", async () => {
    const storage = phone();
    const { outbox } = page(storage, undefined, offline);
    await outbox.enqueue("round", { step: 1 });
    storage.broken.read = true;
    storage.broken.write = true;
    const heard = vi.fn();
    outbox.subscribe(() => heard(outbox.isDurable()));
    await outbox.flush();
    expect(heard).toHaveBeenLastCalledWith(false);
    await outbox.enqueue("round", { step: 2 });
    expect(steps(outbox.list())).toEqual([1, 2]);
  });

  it("writes everything down once there is room again, also what another tab wrote", async () => {
    const storage = phone();
    const { outbox } = page(storage, undefined, offline);
    await outbox.enqueue("round", { step: 1 });
    storage.broken.write = true;
    await outbox.enqueue("round", { step: 2 });
    storage.broken.write = false;
    await page(storage, undefined, offline).outbox.enqueue("round", {
      step: 3,
    });
    await outbox.flush();
    expect(outbox.isDurable()).toBe(true);
    expect(storage.steps().sort()).toEqual([1, 2, 3]);
    expect(steps(outbox.list()).sort()).toEqual([1, 2, 3]);
  });

  it("does not bring work back that was sent while storage failed", async () => {
    const storage = phone();
    let online = false;
    const { outbox, sent } = page(storage, undefined, {
      isOnline: () => online,
    });
    await outbox.enqueue("round", { step: 1 });
    storage.broken.write = true;
    online = true;
    await outbox.flush();
    expect(storage.steps()).toEqual([1]);
    storage.broken.write = false;
    await outbox.flush();
    expect(sent).toEqual([1]);
    expect(storage.steps()).toEqual([]);
  });
});

describe("two tabs of one person", () => {
  it("neither drops what the other wrote, and work sent in one is not sent in the other", async () => {
    const storage = phone();
    let online = false;
    const extra = { isOnline: () => online };
    const one = page(storage, undefined, extra);
    const two = page(storage, undefined, extra);
    await one.outbox.enqueue("round", { step: 1 });
    await two.outbox.enqueue("round", { step: 2 });
    expect(storage.steps()).toEqual([1, 2]);
    online = true;
    await one.outbox.flush();
    await two.outbox.flush();
    expect(one.sent).toEqual([1, 2]);
    expect(two.sent).toEqual([]);
    expect(two.outbox.list()).toEqual([]);
  });
});

describe("a session that ended", () => {
  it("makes everything wait, also through a reconnect, until the person is back", async () => {
    let signedIn = false;
    const send = vi.fn<Send>(() =>
      signedIn ? SENT : { outcome: "signed-out" }
    );
    const { outbox, sent } = page(phone(), send);
    const target = new EventTarget();
    const stop = outbox.start(target);
    await outbox.enqueue("round", { step: 1 });
    await outbox.enqueue("visit", { step: 2 });
    target.dispatchEvent(new Event("online"));
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(outbox.isPaused()).toBe(true);
    expect(outbox.list().map(({ status }) => status)).toEqual([
      "pending",
      "pending",
    ]);
    signedIn = true;
    outbox.resume();
    await vi.waitFor(() => expect(sent).toEqual([1, 2]));
    expect(outbox.isPaused()).toBe(false);
    stop();
  });

  it("can be told by the app, and new work is still written", async () => {
    const storage = phone();
    const { outbox, sent } = page(storage);
    outbox.pause();
    await outbox.enqueue("round", { step: 1 });
    expect(sent).toEqual([]);
    expect(storage.steps()).toEqual([1]);
  });
});

describe("sign-out while work waits", () => {
  it("sends first, and returns nothing when all went out", async () => {
    let online = false;
    const { outbox, sent } = page(phone(), undefined, {
      isOnline: () => online,
    });
    await outbox.enqueue("round", { step: 1 });
    expect(steps(await outbox.sendBeforeSignOut())).toEqual([1]);
    online = true;
    expect(await outbox.sendBeforeSignOut()).toEqual([]);
    expect(sent).toEqual([1]);
  });

  it("names a refused round, but not a refused visit", async () => {
    const { outbox } = page(phone(), () => ({
      code: "no",
      outcome: "rejected",
    }));
    await outbox.enqueue("round", { step: 1 });
    await outbox.enqueue("visit", { step: 2 });
    expect(steps(await outbox.sendBeforeSignOut())).toEqual([1]);
  });

  it("deletes everything unless the person chose to keep it", async () => {
    const storage = phone();
    const { outbox } = page(storage, undefined, offline);
    await outbox.enqueue("round", { step: 1 });
    outbox.clear();
    expect(storage.steps()).toEqual([]);
  });

  it("keeps it unseen and unsent, and the same person sends it at the next sign-in", async () => {
    const storage = phone();
    let online = false;
    const extra = { isOnline: () => online };
    const { outbox, sent } = page(storage, undefined, extra);
    await outbox.enqueue("round", { step: 1 });
    outbox.clear({ keepWaiting: true });
    // A second clean-up, as an app does when its screen goes, deletes nothing.
    outbox.clear();
    online = true;
    outbox.start(new EventTarget());
    await outbox.flush();
    expect(outbox.list()).toEqual([]);
    expect(sent).toEqual([]);
    expect(storage.steps()).toEqual([1]);
    const back = page(storage, undefined, extra);
    await back.outbox.flush();
    expect(back.sent).toEqual([1]);
  });

  it("is neither sent, shown nor deleted by another person on the same phone", async () => {
    const storage = phone();
    const first = page(storage, undefined, offline);
    await first.outbox.enqueue("round", { step: 1 });
    first.outbox.clear({ keepWaiting: true });
    const other = page(storage, undefined, { ownerId: "user-2" });
    await other.outbox.enqueue("round", { step: 2 });
    expect(other.outbox.list()).toEqual([]);
    expect(other.sent).toEqual([2]);
    other.outbox.clear();
    expect(storage.steps()).toEqual([1]);
  });

  it("does not keep a job whose answer arrives just after", async () => {
    const storage = phone();
    let answer: (result: WorkResult<Payload>) => void = () => undefined;
    const { outbox } = page(storage, undefined, {
      send: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const sending = outbox.enqueue("round", { step: 1 });
    outbox.clear({ keepWaiting: true });
    expect(storage.steps()).toEqual([1]);
    answer(SENT);
    await sending;
    expect(storage.steps()).toEqual([]);
  });
});

describe("how long the oldest work has waited", () => {
  it("counts from the oldest waiting job, not from a refused one", () => {
    const at = (hours: number) => new Date(START + hours * HOUR).toISOString();
    const { outbox } = page(
      phone([
        job({ status: "rejected", storedAt: at(-9) }),
        job({ storedAt: at(-2) }),
        job({ storedAt: at(-5) }),
      ]),
      undefined,
      offline
    );
    expect(outbox.oldestWaiting()).toEqual({
      since: at(-5),
      waitedMs: 5 * HOUR,
    });
  });

  it("is null when nothing waits, and never less than nothing", () => {
    expect(page(phone()).outbox.oldestWaiting()).toBeNull();
    const ahead = new Date(START + HOUR).toISOString();
    const { outbox } = page(phone([job({ storedAt: ahead })]));
    expect(outbox.oldestWaiting()?.waitedMs).toBe(0);
  });
});
