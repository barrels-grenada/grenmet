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
 *
 * Work that must never be lost without a word (a signed record): name its kinds
 * in `keepKinds`, show `isDurable()` when it is false, answer `signed-out` from
 * `send` when the session has ended, and close with `clear({ keepWaiting: true })`.
 * Without these a job waits 12 hours and `clear()` deletes everything.
 */

export interface WorkJob<P> {
  /** Set for a kind in `keepKinds`: no clock removes this job. */
  keep?: "until-decided";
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
 *   later jobs wait for this one.
 * - `skip`: could not decide now, but nothing later depends on it (a photo): the
 *   run goes on with the next job and this one is tried again on the next run.
 *   `payload` replaces the stored one, so a job can count its own attempts.
 *   `retryAfterMs` asks for a run after that wait (the earliest of all asks wins),
 *   while the outbox is started, so a backed-off job retries on its own.
 * - `signed-out`: the session has ended. The job waits, and so does everything
 *   else: the outbox pauses until `resume()` or a new outbox at the next sign-in.
 */
export type WorkResult<P> =
  | { outcome: "sent" }
  | { outcome: "signed-out" }
  | { outcome: "rejected"; code: string }
  | { outcome: "retry"; payload?: P }
  | { outcome: "skip"; payload?: P; retryAfterMs?: number };

export interface WorkStore<P> {
  /** False while the jobs live in memory only. A store without it counts as lasting. */
  isDurable?: () => boolean;
  load: () => WorkJob<P>[];
  save: (jobs: WorkJob<P>[]) => void;
}

export interface WorkOutboxOptions<P> {
  isOnline?: () => boolean;
  /**
   * Kinds that never expire, waiting or refused: only the server's yes or the
   * person removes them. Name every kind of one piece of work (its start, its
   * answers, its end), or the rest of it still expires after 12 hours.
   */
  keepKinds?: readonly string[];
  newKey?: () => string;
  now?: () => Date;
  /** The signed-in person's opaque server user id. Make a new outbox for each sign-in. */
  ownerId: string;
  /** Sends one job. A throw counts as `retry`. */
  send: (job: WorkJob<P>) => Promise<WorkResult<P>>;
  store: WorkStore<P>;
}

export interface WorkOutbox<P> {
  /**
   * Closes the outbox and drops this person's queue. Hosts call it on sign-out.
   * `keepWaiting` leaves what `sendBeforeSignOut` returned in storage: it goes out
   * when the same person signs in here again. Offer that only while `isDurable()`.
   * Only the first call counts, so a later clean-up cannot delete kept work.
   */
  clear: (options?: { keepWaiting?: boolean }) => void;
  /** Throws one job away, waiting or refused. Only for a person who asked for it. */
  discard: (key: string) => void;
  /** Removes a refused job the person has read. */
  dismiss: (key: string) => void;
  /**
   * Writes the job, then tries to send the queue when online. `key` lets a
   * host that already tried the call once keep the same idempotency key.
   */
  enqueue: (kind: string, payload: P, key?: string) => Promise<WorkJob<P>>;
  /** Sends every pending job in order. Concurrent calls share one run. */
  flush: () => Promise<void>;
  /** True once `clear()` ran: nothing more is written, so a late `enqueue` is dropped. */
  isClosed: () => boolean;
  /**
   * False when the phone's storage failed and the queue lives in memory only:
   * the person must stay on the page until it is sent. Listeners hear a change;
   * it turns true again once a later write works.
   */
  isDurable: () => boolean;
  /** True while the outbox waits for a sign-in. */
  isPaused: () => boolean;
  list: () => WorkJob<P>[];
  /** Since when the oldest waiting job waits, and for how long; null when none does. */
  oldestWaiting: () => { since: string; waitedMs: number } | null;
  /** Sends nothing until `resume()`; new work is still written. For an ended session. */
  pause: () => void;
  /** Ends the pause and, once started and online, sends what waits. */
  resume: () => void;
  /**
   * Sends what it can, then returns what is still undecided: every waiting job,
   * and refused ones of a kept kind. Empty means the person can sign out.
   */
  sendBeforeSignOut: () => Promise<WorkJob<P>[]>;
  /** Replays on the `online` event. Returns the stop function. */
  start: (
    target?: Pick<Window, "addEventListener" | "removeEventListener">
  ) => () => void;
  subscribe: (listener: () => void) => () => void;
}

/** `retryAfterMs` is kept between these (a bad value cannot spin or sleep for a day). */
const WAKE_MIN_MS = 1000;
const WAKE_MAX_MS = 60 * 60 * 1000;

/** A pending job older than this is dropped: a label read yesterday means nothing today. */
export const PENDING_WORK_MAX_AGE_MS = 12 * 60 * 60 * 1000;
/** A refused job is dropped after this. */
export const REJECTED_WORK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Whether a stored job is past its life (12 h pending, 24 h refused, kept: never) at `now`. */
export function isWorkJobExpired(
  job: Pick<WorkJob<unknown>, "keep" | "status" | "storedAt">,
  now: Date
): boolean {
  if (job.keep === "until-decided") {
    return false;
  }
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

/**
 * One storage key per person, so a shared phone never mixes two people's jobs.
 * `isPayload` must accept what an older version of the app wrote: a job it does
 * not know is dropped at the next write, also one that never expires.
 *
 * When storage fails the queue moves to memory, `isDurable()` says so, and every
 * later save tries the storage again (it was full, and photos have gone since).
 */
export function webStorageWorkStore<P>(
  storageKey: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  isPayload: (value: unknown) => value is P
): WorkStore<P> {
  // Once storage fails the queue lives here, so a job shown on screen is still sent.
  let memory: WorkJob<P>[] | null = storage ? null : [];
  /** What storage held last, for when it can no longer be read. */
  let last: WorkJob<P>[] = [];
  /** Every key this page has known. A stored job with another key is news. */
  const known = new Set<string>();

  function remember(jobs: WorkJob<P>[]): void {
    last = jobs;
    for (const { key } of jobs) {
      known.add(key);
    }
  }

  // Throws when the phone refuses the read.
  function read(from: Pick<Storage, "getItem">): WorkJob<P>[] {
    const raw = from.getItem(storageKey);
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((job): job is WorkJob<P> => isJob(job, isPayload))
        : [];
    } catch {
      // Not our text any more: there is nothing in it to save.
      return [];
    }
  }

  return {
    isDurable: () => memory === null,
    load() {
      if (memory || !storage) {
        return memory ?? [];
      }
      try {
        remember(read(storage));
      } catch {
        memory = last;
      }
      return last;
    },
    save(jobs) {
      if (!storage) {
        memory = jobs;
        return;
      }
      try {
        // Back from memory: another tab, or a page before this one, may have
        // stored jobs this page never saw. They stay; jobs known here do not
        // come back, because they may have been sent meanwhile.
        const unseen = memory
          ? read(storage).filter((job) => !known.has(job.key))
          : [];
        const all = [...unseen, ...jobs];
        storage.setItem(storageKey, JSON.stringify(all));
        memory = null;
        remember(all);
      } catch {
        memory = jobs;
        remember(jobs);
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
  let paused = false;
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

  const { store } = options;
  const isKept = (job: Pick<WorkJob<P>, "keep" | "kind">) =>
    job.keep === "until-decided" ||
    (options.keepKinds?.includes(job.kind) ?? false);
  const isUndecided = (job: WorkJob<P>) =>
    job.status === "pending" || isKept(job);
  const expired = (job: WorkJob<P>) =>
    !isKept(job) && isWorkJobExpired(job, now());

  function mine(all: WorkJob<P>[]): WorkJob<P>[] {
    return all.filter((job) => job.ownerId === ownerId && !expired(job));
  }

  const fresh = () => mine(store.load());
  const isDurable = () => store.isDurable?.() ?? true;

  let jobs = fresh();
  let wasDurable = isDurable();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function commit(change: (current: WorkJob<P>[]) => WorkJob<P>[]): void {
    const all = store.load();
    const next = change(mine(all));
    // Kept work of somebody else under the same key is theirs to send or drop.
    const others = all.filter((job) => job.ownerId !== ownerId && isKept(job));
    store.save([...others, ...next]);
    // Back from memory, the store may hold work this page never saw.
    const current = wasDurable ? next : fresh();
    // After sign-out nothing of this person shows, also not what was kept.
    jobs = closed ? [] : current;
    wasDurable = isDurable();
    notify();
  }

  // Returns false when the run must stop (cannot decide now, or stopped).
  async function sendOne(key: string): Promise<boolean> {
    const job = fresh().find((j) => j.key === key);
    if (job?.status !== "pending") {
      return true;
    }
    let result: WorkResult<P>;
    try {
      result = await options.send(job);
    } catch {
      return false;
    }
    if (result.outcome === "signed-out") {
      pause();
      return false;
    }
    if (result.outcome === "retry" || result.outcome === "skip") {
      const { payload } = result;
      if (result.outcome === "skip" && result.retryAfterMs !== undefined) {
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
    // Expired jobs are gone from the screen as well as from the queue. While
    // storage fails, every run tries to write again.
    if (fresh().length !== jobs.length || !(wasDurable && isDurable())) {
      commit((cur) => cur);
    }
    for (const { key } of fresh().filter((j) => j.status === "pending")) {
      if (stopped || paused || !isOnline() || !(await sendOne(key))) {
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
      running = drain().finally(() => {
        running = null;
      });
    }
    return running;
  }

  function pause(): void {
    if (!paused) {
      paused = true;
      cancelWake();
      notify();
    }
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
      if (isKept(job)) {
        job.keep = "until-decided";
      }
      if (closed) {
        // Cleared while this call was in flight (sign-out): write nothing.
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
    dismiss(key) {
      commit((cur) =>
        cur.filter((j) => !(j.key === key && j.status === "rejected"))
      );
    },
    discard(key) {
      commit((cur) => cur.filter((j) => j.key !== key));
    },
    isClosed: () => closed,
    isDurable,
    isPaused: () => paused,
    pause,
    resume() {
      if (!paused) {
        return;
      }
      paused = false;
      notify();
      if (starts > 0 && isOnline()) {
        void flush();
      }
    },
    oldestWaiting() {
      const times = jobs
        .filter((job) => job.status === "pending")
        .map((job) => Date.parse(job.storedAt))
        .filter((at) => !Number.isNaN(at));
      if (times.length === 0) {
        return null;
      }
      const since = Math.min(...times);
      return {
        since: new Date(since).toISOString(),
        // A phone clock that was set back must not give a negative wait.
        waitedMs: Math.max(0, now().getTime() - since),
      };
    },
    async sendBeforeSignOut() {
      await flush();
      return jobs.filter(isUndecided);
    },
    clear({ keepWaiting = false } = {}) {
      if (closed) {
        return;
      }
      stopped = true;
      closed = true;
      cancelWake();
      commit((cur) => (keepWaiting ? cur.filter(isUndecided) : []));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(target = window) {
      if (closed) {
        // Kept work waits for the next sign-in, never for this one.
        return () => undefined;
      }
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
