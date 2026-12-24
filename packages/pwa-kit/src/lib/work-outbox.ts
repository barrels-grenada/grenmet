/**
 * A small offline outbox for staff work (ADR-0079 decision 2 and its 11 Dec
 * amendment): a visit, a problem report. A job is written to storage first,
 * then sent. Jobs go out one at a time in the order they were made, because a
 * later job may depend on an earlier one (finish a visit that has to start
 * first). The first job that cannot be decided now (no connection, server
 * error) stops the run and is tried again on the window `online` event. A job
 * is removed only once the server has answered for it; the job's own key lets
 * the server drop a repeat when a reply was lost.
 *
 * `punch-outbox.ts` stays the clock-in outbox. This one keeps no cross-tab
 * claim: the host chooses the store (`webStorageWorkStore`; Janitor uses
 * `localStorage`, so the queue survives closing the app). Two tabs open on the
 * same person would each send the queue, so a host must keep one tab per
 * person (the job key still lets the server drop the repeat). Storage and the
 * network call are injected: this package holds no API client.
 */

export interface WorkJob<P> {
  /** Idempotency key: the same key always means the same job. */
  key: string;
  /** What kind of job this is; the host's `send` decides what it means. */
  kind: string;
  /** The opaque server user id of the person who made it. */
  ownerId: string;
  payload: P;
  /** A short code from the server for a refused job. Never personal. */
  rejectCode?: string;
  /** "pending" waits for a connection; "rejected" was refused for good. */
  status: "pending" | "rejected";
  /** The phone's clock when the job was written, ISO 8601. */
  storedAt: string;
}

/**
 * What the server said about one job.
 * - `sent`: accepted, or already there (a repeated key).
 * - `rejected`: refused for good; kept for the person to read, not retried.
 * - `retry`: could not decide now. `payload` replaces the stored payload, so a
 *   job that finished its first step remembers it. The run stops here, so
 *   later jobs wait for this one. `retryAfterMs` asks for another run after
 *   that wait, as for `skip`.
 * - `skip`: could not decide now, but nothing later depends on it (a photo): the
 *   run goes on with the next job and this one is tried again on the next run.
 *   `payload` replaces the stored one, so a job can count its own attempts.
 *   `retryAfterMs` asks for a run after that wait (the earliest of all asks wins),
 *   while the outbox is started, so a backed-off job retries on its own.
 */
export type WorkResult<P> =
  | { outcome: "sent" }
  | { outcome: "rejected"; code: string }
  | { outcome: "retry"; payload?: P; retryAfterMs?: number }
  | { outcome: "skip"; payload?: P; retryAfterMs?: number };

export interface WorkStore<P> {
  load: () => WorkJob<P>[];
  save: (jobs: WorkJob<P>[]) => void;
}

export interface WorkOutboxOptions<P> {
  isOnline?: () => boolean;
  /**
   * Names one person's queue in one app. Windows that give the same name send one at a
   * time (Web Locks), so a job of several steps is not begun twice.
   */
  lockName?: string;
  newKey?: () => string;
  now?: () => Date;
  /** Told of jobs dropped for their age, as they go, so the host can say so. */
  onExpired?: (jobs: readonly WorkJob<P>[]) => void;
  /** The signed-in person's opaque server user id. Make a new outbox for each sign-in. */
  ownerId: string;
  /** Sends one job. A throw counts as `retry`. */
  send: (job: WorkJob<P>) => Promise<WorkResult<P>>;
  store: WorkStore<P>;
}

export interface WorkOutbox<P> {
  /** Drops this person's queue, whatever is in it, and closes the outbox. */
  clear: () => void;
  /**
   * Stops the outbox and keeps what is stored: nothing more is sent or added. For a
   * host that deletes only the jobs it has named to the person.
   */
  close: () => void;
  /** Removes a refused job the person has read. */
  dismiss: (key: string) => void;
  /**
   * Writes the job, then tries to send the queue when online. `key` lets a
   * host that already tried the call once keep the same idempotency key.
   */
  enqueue: (kind: string, payload: P, key?: string) => Promise<WorkJob<P>>;
  /** Sends every pending job in order. Concurrent calls share one run. */
  flush: () => Promise<void>;
  /** True once `clear()` or `close()` ran: nothing more is written, so a late `enqueue` is dropped. */
  isClosed: () => boolean;
  /** The jobs as of the last change this outbox made, for a screen. */
  list: () => WorkJob<P>[];
  /** Drops what has expired and reads the store again, without sending. */
  refresh: () => void;
  /** Replays on the `online` event. Returns the stop function. */
  start: (
    target?: Pick<Window, "addEventListener" | "removeEventListener">
  ) => () => void;
  /** The jobs as they are kept now, also where the phone could not store them. */
  stored: () => WorkJob<P>[];
  subscribe: (listener: () => void) => () => void;
}

/** `retryAfterMs` is kept between these (a bad value cannot spin or sleep for a day). */
const WAKE_MIN_MS = 1000;
const WAKE_MAX_MS = 60 * 60 * 1000;

/** A pending job older than this is dropped: a label read yesterday means nothing today. */
export const PENDING_WORK_MAX_AGE_MS = 12 * 60 * 60 * 1000;
/** A refused job is dropped after this. */
export const REJECTED_WORK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Whether a stored job is past its life (12 h pending, 24 h refused) at `now`. */
export function isWorkJobExpired(
  job: Pick<WorkJob<unknown>, "status" | "storedAt">,
  now: Date
): boolean {
  const age = now.getTime() - Date.parse(job.storedAt);
  if (Number.isNaN(age)) {
    return true;
  }
  return (
    age >
    (job.status === "pending"
      ? PENDING_WORK_MAX_AGE_MS
      : REJECTED_WORK_MAX_AGE_MS)
  );
}

/** One storage key per person, so a shared phone never mixes two people's jobs. */
export function webStorageWorkStore<P>(
  storageKey: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  isPayload: (value: unknown) => value is P
): WorkStore<P> {
  // Once storage fails the queue lives here, so a job shown on screen is still sent.
  let memory: WorkJob<P>[] | null = storage ? null : [];
  return {
    load() {
      if (memory) {
        return memory;
      }
      try {
        const raw = storage?.getItem(storageKey);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
          ? parsed.filter((job): job is WorkJob<P> => isJob(job, isPayload))
          : [];
      } catch {
        memory = [];
        return memory;
      }
    },
    save(jobs) {
      if (memory) {
        memory = jobs;
        return;
      }
      try {
        storage?.setItem(storageKey, JSON.stringify(jobs));
      } catch {
        memory = jobs;
      }
    },
  };
}

function isJob<P>(
  value: unknown,
  isPayload: (value: unknown) => value is P
): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v.key === "string" &&
    typeof v.kind === "string" &&
    typeof v.ownerId === "string" &&
    typeof v.storedAt === "string" &&
    (v.status === "pending" || v.status === "rejected") &&
    isPayload(v.payload)
  );
}

/** Runs `task` once no other window holds `name`; at once where Web Locks are missing. */
async function inTurn(
  name: string | undefined,
  task: () => Promise<void>
): Promise<void> {
  const locks =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as { locks?: LockManager }).locks;
  if (name === undefined || !locks) {
    await task();
    return;
  }
  await locks.request(name, task);
}

export function createWorkOutbox<P>(
  options: WorkOutboxOptions<P>
): WorkOutbox<P> {
  const now = options.now ?? (() => new Date());
  const newKey = options.newKey ?? (() => crypto.randomUUID());
  const isOnline = options.isOnline ?? (() => navigator.onLine);
  const { ownerId } = options;
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new Error("ownerId must be a non-empty server user id");
  }
  const listeners = new Set<() => void>();
  let running: Promise<void> | null = null;
  let rerun = false;
  let stopped = false;
  let closed = false;
  let starts = 0;
  let wake: { at: number; timer: ReturnType<typeof setTimeout> } | null = null;

  function cancelWake(): void {
    if (wake) {
      clearTimeout(wake.timer);
      wake = null;
    }
  }

  // Runs the queue after `ms`, keeping only the earliest ask; idle unless started.
  function wakeIn(requested: number): void {
    if (stopped || starts === 0) {
      return;
    }
    // A bad or tiny ask must not spin the run; a huge one still wakes within the hour.
    const ms = Math.min(
      WAKE_MAX_MS,
      Math.max(
        WAKE_MIN_MS,
        Number.isFinite(requested) ? requested : WAKE_MIN_MS
      )
    );
    const at = Date.now() + ms;
    if (wake && wake.at <= at) {
      return;
    }
    cancelWake();
    const timer = setTimeout(() => {
      wake = null;
      void flush();
    }, ms);
    wake = { at, timer };
  }

  /** The job whose answer is on the way: it is not dropped before that has come. */
  let sending: string | null = null;
  const expired = (job: WorkJob<P>) =>
    job.key !== sending && isWorkJobExpired(job, now());

  function fresh(): WorkJob<P>[] {
    return options.store
      .load()
      .filter((job) => job.ownerId === ownerId && !expired(job));
  }

  let jobs = fresh();

  const tooOld = () =>
    options.store
      .load()
      .filter((job) => job.ownerId === ownerId && expired(job));

  function commit(change: (current: WorkJob<P>[]) => WorkJob<P>[]): void {
    const dropped = tooOld();
    jobs = change(fresh());
    options.store.save(jobs);
    if (dropped.length > 0) {
      options.onExpired?.(dropped);
    }
    for (const listener of listeners) {
      listener();
    }
  }

  // Returns false when the run must stop (cannot decide now, or stopped).
  async function sendOne(key: string): Promise<boolean> {
    const job = fresh().find((j) => j.key === key);
    if (job?.status !== "pending") {
      return true;
    }
    sending = key;
    try {
      return settle(key, await options.send(job));
    } catch {
      return false;
    } finally {
      sending = null;
    }
  }

  /** Records what the server said about a job. Returns false when the run must stop. */
  function settle(key: string, result: WorkResult<P>): boolean {
    if (result.outcome === "retry" || result.outcome === "skip") {
      sending = null; // Undecided: its age counts again.
      const { payload } = result;
      if (result.retryAfterMs !== undefined) {
        wakeIn(result.retryAfterMs);
      }
      if (payload !== undefined) {
        commit((cur) =>
          cur.map((j) => (j.key === key ? { ...j, payload } : j))
        );
      }
      return result.outcome === "skip";
    }
    if (result.outcome === "rejected") {
      const { code } = result;
      commit((cur) =>
        cur.map((j) =>
          j.key === key ? { ...j, status: "rejected", rejectCode: code } : j
        )
      );
    } else {
      commit((cur) => cur.filter((j) => j.key !== key));
    }
    return true;
  }

  async function run(): Promise<boolean> {
    let progressed = false;
    const current = fresh();
    if (current.length !== jobs.length || tooOld().length > 0) {
      // Expired jobs are gone from the screen as well as from the queue.
      commit((cur) => cur);
    }
    for (const { key } of current.filter((j) => j.status === "pending")) {
      if (stopped || !isOnline() || !(await sendOne(key))) {
        return progressed;
      }
      progressed = true;
    }
    return progressed;
  }

  async function drain(): Promise<void> {
    // A flush that arrives mid-run (a job written after the run read the queue)
    // asks for another pass; only outside callers set `rerun`, so this ends.
    do {
      rerun = false;
      await run();
    } while (rerun && !stopped);
  }

  function flush(): Promise<void> {
    if (running) {
      rerun = true;
    } else {
      running = inTurn(options.lockName, drain).finally(() => {
        running = null;
      });
    }
    return running;
  }

  function close(): void {
    stopped = true;
    closed = true;
    cancelWake();
  }

  return {
    async enqueue(kind, payload, key) {
      const job: WorkJob<P> = {
        key: key ?? newKey(),
        kind,
        ownerId,
        payload,
        status: "pending",
        storedAt: now().toISOString(),
      };
      if (closed) {
        // Closed while this call was in flight (sign-out): write nothing.
        return job;
      }
      commit((cur) => [...cur, job]);
      if (isOnline()) {
        await flush();
      }
      return job;
    },
    flush,
    list: () => jobs,
    stored: fresh,
    dismiss(key) {
      commit((cur) =>
        cur.filter((j) => !(j.key === key && j.status === "rejected"))
      );
    },
    isClosed: () => closed,
    refresh() {
      if (!closed && (tooOld().length > 0 || fresh().length !== jobs.length)) {
        commit((cur) => cur);
      }
    },
    clear() {
      close();
      commit(() => []);
    },
    close,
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
          cancelWake();
        }
      };
    },
  };
}
