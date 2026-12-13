/**
 * Offline outbox for clock-in punches (ADR-0079 decision 2, ADR-0040).
 *
 * A punch is written to the outbox first, then sent. Each punch carries an
 * idempotency key, the phone's own time and the location accuracy; the server
 * adds its receipt time and stays authoritative. The outbox replays on the
 * window `online` event (Background Sync is Chromium-only), one flush at a
 * time, and removes a punch only once the server has answered for it, so a
 * punch is sent exactly once from this phone's point of view. The key lets the
 * server drop the rare repeat (a reply lost on a bad connection).
 *
 * Storage and the network call are injected: this package holds no API client.
 */

export interface QueuedPunch {
  /** Location accuracy in metres, or null when no fix was given. */
  accuracyMeters: number | null;
  /** The phone's clock when the button was pressed, ISO 8601. */
  deviceTime: string;
  /** Idempotency key: the same key always means the same punch. */
  key: string;
  /**
   * The signed-in person who made the punch. Only they may send it. It is the
   * opaque server user id, never an email or other personal data: it forms
   * part of the storage key name.
   */
  ownerId: string;
  /** A short code from the server for a rejected punch. Never personal. */
  rejectCode?: string;
  /**
   * Set while one tab is sending this punch (ISO 8601). Another tab skips the
   * punch until the lease ends, so a crashed tab cannot block it for good.
   */
  sendingSince?: string;
  /** "pending" waits for a connection; "rejected" was refused for good. */
  status: "pending" | "rejected";
  /**
   * The phone's clock when the punch was written to the outbox, ISO 8601. The
   * 12 and 24 hour expiry counts from it, so a clock stepped back later never
   * drops a real punch. Old entries without it fall back to `deviceTime`.
   */
  storedAt?: string;
  /** The clock point's token, read from its tag or code. */
  token: string;
}

/**
 * What the server said about one punch.
 * - `sent`: accepted (now waiting for supervisor approval).
 * - `duplicate`: the server already has this key; treated as sent.
 * - `rejected`: refused for good (bad token, no shift); kept, not retried.
 * - `retry`: could not decide now (offline, server error); kept and retried.
 */
export type SendResult =
  | { outcome: "sent" }
  | { outcome: "duplicate" }
  | { outcome: "rejected"; code: string }
  | { outcome: "retry" };

export interface OutboxStore {
  load: () => QueuedPunch[];
  save: (punches: QueuedPunch[]) => void;
}

export interface PunchInput {
  accuracyMeters: number | null;
  token: string;
}

export interface PunchOutboxOptions {
  isOnline?: () => boolean;
  newKey?: () => string;
  now?: () => Date;
  /**
   * The signed-in person's opaque server user id (never an email). Must not be
   * empty or whitespace. Make a new outbox for each sign-in.
   */
  ownerId: string;
  /**
   * Sends one punch. The host's `send` must return `retry` when
   * `punch.ownerId` is not the signed-in user, so one person's punch is never
   * sent under another person's session.
   */
  send: (punch: QueuedPunch) => Promise<SendResult>;
  store: OutboxStore;
}

export interface PunchOutbox {
  /** Drops this person's queue. Hosts call it on sign-out. */
  clear: () => void;
  /** Removes a rejected punch the person has read. */
  dismiss: (key: string) => void;
  /** Writes the punch, then tries to send it when online. */
  enqueue: (input: PunchInput) => Promise<QueuedPunch>;
  /** Sends every pending punch in order. Concurrent calls share one run. */
  flush: () => Promise<void>;
  list: () => QueuedPunch[];
  /** Replays on the `online` event. Returns the stop function. */
  start: (
    target?: Pick<Window, "addEventListener" | "removeEventListener">
  ) => () => void;
  subscribe: (listener: () => void) => () => void;
}

const STORAGE_PREFIX = "pwa-kit.punches.";

/**
 * One key per person, so a shared phone never mixes two people's punches.
 * `ownerId` is the opaque server user id, never an email: it is part of the
 * storage key name. An empty or whitespace id throws.
 */
export function localStorageOutboxStore(
  ownerId: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage()
): OutboxStore {
  assertOwnerId(ownerId);
  const storageKey = `${STORAGE_PREFIX}${ownerId}`;
  // Once storage fails, the queue lives here so load and save agree and a
  // punch shown on screen is still sent.
  let memory: QueuedPunch[] | null = storage ? null : [];
  return {
    load() {
      if (memory) {
        return memory;
      }
      try {
        const raw = storage?.getItem(storageKey);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter(isQueuedPunch) : [];
      } catch {
        memory = [];
        return memory;
      }
    },
    save(punches) {
      try {
        // Always try storage first, also after an earlier failure, so punches
        // sent from memory are removed from localStorage and not re-sent.
        storage?.setItem(storageKey, JSON.stringify(punches));
        memory = storage ? null : punches;
      } catch {
        // A phone that refuses storage keeps the queue in memory only.
        memory = punches;
      }
    },
  };
}

/**
 * Removes every person's stored punches. Hosts call it on sign-out.
 *
 * It reaches localStorage only. A queue held in memory after a storage failure
 * is out of its reach, so on sign-out a host must also call `outbox.clear()`
 * and stop the outbox (the function `start()` returned), or one person's
 * queued punches could be sent under the next person's session.
 */
export function clearAllPunchOutboxes(
  storage: Pick<
    Storage,
    "key" | "length" | "removeItem"
  > | null = safeLocalStorage()
): void {
  if (!storage) {
    return;
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k?.startsWith(STORAGE_PREFIX)) {
        keys.push(k);
      }
    }
    for (const k of keys) {
      storage.removeItem(k);
    }
  } catch {
    // Nothing more can be done on a phone that refuses storage.
  }
}

function assertOwnerId(ownerId: string): void {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new Error("ownerId must be a non-empty server user id");
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function isQueuedPunch(value: unknown): value is QueuedPunch {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v.key === "string" &&
    typeof v.token === "string" &&
    typeof v.ownerId === "string" &&
    typeof v.deviceTime === "string" &&
    (v.accuracyMeters === null || typeof v.accuracyMeters === "number") &&
    (v.storedAt === undefined || typeof v.storedAt === "string") &&
    (v.sendingSince === undefined || typeof v.sendingSince === "string") &&
    (v.status === "pending" || v.status === "rejected")
  );
}

/** Pending punches older than this are dropped: the clock point's token should not linger. */
export const PENDING_PUNCH_MAX_AGE_MS = 12 * 60 * 60 * 1000;
/** Refused punches are dropped after this. */
export const REJECTED_PUNCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A stored time further ahead of now than this counts as expired. */
export const FUTURE_PUNCH_MAX_MS = 24 * 60 * 60 * 1000;
/** How long one tab's claim on a punch holds before another tab may send it. */
export const PUNCH_SEND_LEASE_MS = 60 * 1000;

export function createPunchOutbox(options: PunchOutboxOptions): PunchOutbox {
  const now = options.now ?? (() => new Date());
  const newKey = options.newKey ?? (() => crypto.randomUUID());
  const isOnline = options.isOnline ?? (() => navigator.onLine);
  const listeners = new Set<() => void>();
  const { ownerId } = options;
  assertOwnerId(ownerId);
  let running: Promise<void> | null = null;
  let rerun = false;
  let leaseTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeAt: number | null = null;
  // Set by stop() and clear(): no wake-up may be armed until start() runs.
  let stopped = false;
  // Hosts may start replay more than once (above the tabs, and in the Me tab);
  // it stops only when the last of them stops.
  let starts = 0;

  function stopTimer(): void {
    if (leaseTimer !== null) {
      clearTimeout(leaseTimer);
      leaseTimer = null;
    }
  }

  // A punch claimed by a tab that may have died is retried once its lease ends.
  function scheduleWake(): void {
    stopTimer();
    if (stopped) {
      wakeAt = null;
      return;
    }
    if (wakeAt === null) {
      return;
    }
    const delay = Math.max(wakeAt - now().getTime(), 0) + 1;
    wakeAt = null;
    leaseTimer = setTimeout(() => {
      leaseTimer = null;
      if (!stopped) {
        void flush();
      }
    }, delay);
  }

  // Age counts from the local stored-at time (device time for old entries).
  // A negative age (clock stepped back) never expires a punch: it is sent and
  // the server, which is authoritative on time, decides.
  function expired(p: QueuedPunch): boolean {
    const age = now().getTime() - Date.parse(p.storedAt ?? p.deviceTime);
    // A time more than a day ahead is a clock error that never heals: drop it.
    // A smaller negative age is kept and sent; the server decides on time.
    if (Number.isNaN(age) || age < -FUTURE_PUNCH_MAX_MS) {
      return true;
    }
    return (
      age >
      (p.status === "pending"
        ? PENDING_PUNCH_MAX_AGE_MS
        : REJECTED_PUNCH_MAX_AGE_MS)
    );
  }

  // Reads the store afresh (another tab may have written), keeps this
  // person's unexpired punches only.
  function fresh(): QueuedPunch[] {
    return options.store
      .load()
      .filter((p) => p.ownerId === ownerId && !expired(p));
  }

  let punches = fresh();

  function commit(change: (current: QueuedPunch[]) => QueuedPunch[]): void {
    punches = change(fresh());
    options.store.save(punches);
    for (const listener of listeners) {
      listener();
    }
  }

  function claimed(p: QueuedPunch): boolean {
    if (!p.sendingSince) {
      return false;
    }
    const age = now().getTime() - Date.parse(p.sendingSince);
    return age >= 0 && age < PUNCH_SEND_LEASE_MS;
  }

  function release(key: string): void {
    commit((cur) =>
      cur.map((p) => {
        if (p.key !== key) {
          return p;
        }
        const { sendingSince: _released, ...rest } = p;
        return rest;
      })
    );
  }

  // Marks a still-pending, unclaimed punch in flight and returns it. A punch
  // claimed by another tab is left, and a wake-up is planned for its lease end.
  function claim(key: string): QueuedPunch | null {
    const queued = fresh().find((p) => p.key === key);
    if (queued?.status !== "pending") {
      return null;
    }
    if (claimed(queued)) {
      const end = Date.parse(queued.sendingSince ?? "") + PUNCH_SEND_LEASE_MS;
      wakeAt = wakeAt === null ? end : Math.min(wakeAt, end);
      return null;
    }
    const mark = { ...queued, sendingSince: now().toISOString() };
    commit((cur) => cur.map((p) => (p.key === key ? mark : p)));
    return queued;
  }

  async function run(): Promise<boolean> {
    let progressed = false;
    const keys = fresh()
      .filter((p) => p.status === "pending")
      .map((p) => p.key);
    for (const key of keys) {
      // stop() or clear() may have run during the previous send: the answer
      // to that send is already recorded, but nothing more is sent.
      if (stopped || !isOnline()) {
        return progressed;
      }
      // Best-effort guard against another tab sending the same punch on one
      // `online` event: re-read, skip a punch that is gone or claimed, and
      // mark it in flight before sending. The real guard is the server's
      // idempotency key.
      const queued = claim(key);
      if (!queued) {
        continue;
      }
      let result: SendResult;
      try {
        result = await options.send(queued);
      } catch {
        release(key);
        return progressed;
      }
      if (result.outcome === "retry") {
        release(key);
        return progressed;
      }
      progressed = true;
      if (result.outcome === "rejected") {
        commit((cur) =>
          cur.map((p) =>
            p.key === queued.key
              ? {
                  ...p,
                  sendingSince: undefined,
                  status: "rejected",
                  rejectCode: result.code,
                  // The clock point's code is not kept once the punch is refused.
                  token: "",
                }
              : p
          )
        );
      } else {
        commit((cur) => cur.filter((p) => p.key !== queued.key));
      }
    }
    return progressed;
  }

  // Punches queued during a run are sent after it, as long as it made progress.
  async function drain(): Promise<void> {
    let progressed: boolean;
    do {
      rerun = false;
      progressed = await run();
    } while (rerun && progressed && !stopped);
    // A flush that asked for another pass without progress is not owed one.
    rerun = false;
    scheduleWake();
  }

  function flush(): Promise<void> {
    if (running) {
      rerun = true;
    } else {
      running = drain().finally(() => {
        running = null;
        // A flush may land after the drain loop's last check: run again then.
        return rerun && !stopped ? flush() : undefined;
      });
    }
    return running;
  }

  return {
    async enqueue(input) {
      const punch: QueuedPunch = {
        key: newKey(),
        ownerId,
        token: input.token,
        deviceTime: now().toISOString(),
        storedAt: now().toISOString(),
        accuracyMeters: input.accuracyMeters,
        status: "pending",
      };
      commit((cur) => [...cur, punch]);
      if (isOnline()) {
        await flush();
      }
      return punch;
    },
    flush,
    list: () => punches,
    dismiss(key) {
      commit((cur) =>
        cur.filter((p) => !(p.key === key && p.status === "rejected"))
      );
    },
    clear() {
      stopped = true;
      stopTimer();
      wakeAt = null;
      commit(() => []);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(target = window) {
      const onOnline = () => {
        void flush();
      };
      stopped = false;
      starts += 1;
      let active = true;
      target.addEventListener("online", onOnline);
      if (isOnline()) {
        void flush();
      }
      return () => {
        if (!active) {
          return;
        }
        active = false;
        starts -= 1;
        target.removeEventListener("online", onOnline);
        if (starts === 0) {
          stopped = true;
          stopTimer();
          wakeAt = null;
        }
      };
    },
  };
}
