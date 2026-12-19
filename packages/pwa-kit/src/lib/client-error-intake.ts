/**
 * Sends the errors a phone app catches to the API's error intake
 * (POST /api/v1/monitoring/public/client-errors). Codes only: the app, an area
 * code, the error's class name, the time and a count. Never a message, a stack,
 * a URL, a scanned value or anything that identifies a person.
 *
 * Repeats of one error are coalesced. A report that cannot be sent (no signal,
 * a server that is not ready) waits in the phone's storage, at most QUEUE_LIMIT
 * reports, and is dropped once it is older than a day.
 *
 * A failed send is retried by a timer, after a wait that doubles from 30 s to
 * 10 min (or follows a valid Retry-After, at least 1 s, at most a day). A 202
 * (accepted but not forwarded), a 404 (an older API without the intake), a 429
 * and a 5xx all keep the report and retry; other refusals drop it. Until that wait ends,
 * only the retry timer sends: a new error or a flush just queues, so a busy or
 * failing server is not hit every few seconds. A stalled request gives up after
 * 15 s and counts as a failure.
 */
import { ERROR_REPORT_EVENT } from "./report-error";

export const QUEUE_KEY = "pwa-error-intake.queue";
/** Most reports kept while waiting to send (the oldest go first). */
export const QUEUE_LIMIT = 50;
/** Reports older than this are dropped, never sent. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** How long a repeat waits to be coalesced before it is sent. */
const DEFAULT_FLUSH_DELAY_MS = 5000;
/** First retry delay after a refused or failed send; doubles each time, up to the cap. */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 600_000;
/** The longest a server's Retry-After is honoured (a queued report lives a day). */
const RETRY_AFTER_MAX_MS = 24 * 60 * 60 * 1000;
/** A waiting row this close to expiry takes no new occurrences (its time would drop them). */
const NEAR_EXPIRY_MS = 60 * 60 * 1000;
/** The shortest wait after a refusal, whatever Retry-After says (0 included). */
const RETRY_MIN_MS = 1000;
/** A request that has not answered by then is abandoned as a failure. */
const FETCH_TIMEOUT_MS = 15_000;
const DIGITS = /^\d+$/u;

const AREA_RULE = /^[a-z][a-z0-9-]{1,39}$/u;
const CLASS_RULE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
const RELEASE_RULE = /^[A-Za-z0-9._+-]{1,32}$/u;

/** The body the API takes. Nothing else is ever sent. */
export interface ClientErrorBody {
  app: string;
  area: string;
  count: number;
  error_class: string;
  /** Chosen once per queued row and reused on every retry, so the API drops a replay. */
  id?: string;
  occurred_at: string;
  release?: string;
}

interface QueuedReport extends ClientErrorBody {
  id: string;
}

export interface ErrorIntakeOptions {
  /** The phone app's name, one of the API's known apps. */
  app: string;
  /** Full URL of the intake. Empty means the app is not connected: nothing is listened to. */
  endpoint: string;
  /** Milliseconds a repeat waits to be coalesced. Tests use 0. */
  flushDelayMs?: number;
  /** The clock (ms since epoch). */
  now?: () => number;
  /** Optional build version, sent as `release` when it fits the rules. */
  release?: string;
  /** Where the queue waits. Defaults to localStorage, or memory when that is blocked. */
  storage?: Storage | null;
}

let idCounter = 0;

/** A fresh report id (letters, digits and dashes, 8 to 64 long): a UUID when the browser has one. */
function newReportId(now: number): string {
  idCounter += 1;
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Math.floor(Math.random() * 1e12).toString(36)}`;
  return `${random}-${now.toString(36)}-${idCounter}`;
}

/** Retry-After as milliseconds: a count of seconds, or an HTTP date. */
function retryAfterMilliseconds(
  value: string | null,
  now: number
): number | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (DIGITS.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** The error's class name, read from `name` (never the message). */
export function errorClassName(error: unknown): string {
  if (typeof error === "object" && error !== null && "name" in error) {
    const { name } = error;
    if (typeof name === "string" && CLASS_RULE.test(name)) {
      return name;
    }
  }
  return "Unknown";
}

function areaOrOther(area: string): string {
  return AREA_RULE.test(area) ? area : "other";
}

function safeStorage(preferred: Storage | null | undefined): Storage | null {
  if (preferred !== undefined) {
    return preferred;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** A stored row is kept only if it has the shape and value rules the API takes. */
function isStoredReport(value: unknown): value is QueuedReport {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const row = value as Record<string, unknown>;
  const { id, app, area, error_class, occurred_at, count, release } = row;
  return (
    typeof id === "string" &&
    typeof app === "string" &&
    typeof area === "string" &&
    AREA_RULE.test(area) &&
    typeof error_class === "string" &&
    CLASS_RULE.test(error_class) &&
    typeof occurred_at === "string" &&
    Number.isFinite(Date.parse(occurred_at)) &&
    typeof count === "number" &&
    Number.isInteger(count) &&
    count >= 1 &&
    count <= QUEUE_LIMIT &&
    (release === undefined ||
      (typeof release === "string" && RELEASE_RULE.test(release)))
  );
}

/** Rows read back from storage; anything malformed (or tampered with) is dropped. */
function parseQueue(raw: string | null): QueuedReport[] {
  if (!raw) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(isStoredReport) : [];
  } catch {
    return [];
  }
}

/**
 * Installs the listeners and returns a function that removes them. Does nothing
 * (and returns a no-op) when no endpoint is configured.
 */
export function installErrorIntake(options: ErrorIntakeOptions): () => void {
  if (!options.endpoint) {
    return () => undefined;
  }
  const endpoint = options.endpoint;
  const flushDelay = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  const clock = options.now ?? Date.now;
  // Once a write fails, the queue lives in memory for the rest of the page,
  // so storage and memory never disagree about what is still waiting.
  let storage = safeStorage(options.storage);
  let memoryQueue: QueuedReport[] = [];
  const pending = new Map<string, ClientErrorBody>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  // Earliest time a send other than the retry timer may start (after a refusal).
  let notBefore = 0;
  let sending = false;
  let disposed = false;

  const readQueue = (): QueuedReport[] => {
    if (storage) {
      try {
        return parseQueue(storage.getItem(QUEUE_KEY));
      } catch {
        storage = null;
      }
    }
    return memoryQueue;
  };

  const writeQueue = (queue: QueuedReport[]): void => {
    if (storage) {
      try {
        storage.setItem(QUEUE_KEY, JSON.stringify(queue));
        return;
      } catch {
        // Storage is full or blocked: move the queue to memory for good.
        storage = null;
      }
    }
    memoryQueue = queue;
  };

  const isFresh = (report: ClientErrorBody): boolean => {
    const at = Date.parse(report.occurred_at);
    return Number.isFinite(at) && clock() - at <= MAX_AGE_MS;
  };

  /**
   * Adds to the queue. Waiting rows for the same error take the count up to
   * QUEUE_LIMIT; the remainder becomes a new row, so no occurrence is lost.
   */
  const enqueue = (report: ClientErrorBody): void => {
    const queue = readQueue().filter(isFresh);
    let remaining = report.count;
    for (const item of queue) {
      if (remaining === 0) {
        break;
      }
      if (
        item.area === report.area &&
        item.error_class === report.error_class &&
        item.count < QUEUE_LIMIT &&
        clock() - Date.parse(item.occurred_at) <= MAX_AGE_MS - NEAR_EXPIRY_MS
      ) {
        const room = Math.min(remaining, QUEUE_LIMIT - item.count);
        item.count += room;
        remaining -= room;
      }
    }
    while (remaining > 0) {
      const take = Math.min(remaining, QUEUE_LIMIT);
      queue.push({ ...report, count: take, id: newReportId(clock()) });
      remaining -= take;
    }
    writeQueue(queue.slice(-QUEUE_LIMIT));
  };

  const post = async (
    report: ClientErrorBody
  ): Promise<{ status: number; retryAfterMs: number | undefined }> => {
    // Explicit fields only: the queue's internal id is never sent.
    const body: ClientErrorBody = {
      app: report.app,
      area: report.area,
      error_class: report.error_class,
      occurred_at: report.occurred_at,
      count: report.count,
      ...(report.id ? { id: report.id } : {}),
      ...(report.release ? { release: report.release } : {}),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true,
        credentials: "omit",
        signal: controller.signal,
      });
      return {
        status: response.status,
        retryAfterMs: retryAfterMilliseconds(
          response.headers.get("retry-after"),
          clock()
        ),
      };
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Schedules the next send after a refused or failed one, with no browser event
   * needed. Retry-After is honoured; otherwise the wait doubles up to the cap.
   */
  const scheduleRetry = (retryAfterMs: number | undefined): void => {
    if (disposed || retryTimer !== undefined) {
      return;
    }
    failures += 1;
    const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
    const delay =
      retryAfterMs === undefined
        ? Math.max(RETRY_MIN_MS, backoff)
        : Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_MIN_MS, retryAfterMs));
    notBefore = clock() + delay;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void sendQueue(true);
    }, delay);
  };

  /**
   * Removes the submitted count from a row once it has been accepted. Re-reads
   * first: a flush may have added occurrences to the row meanwhile, and those stay.
   */
  const dropSubmitted = (id: string, submitted: number): void => {
    const current = readQueue();
    const row = current.find((item) => item.id === id);
    const remaining = row ? row.count - submitted : 0;
    writeQueue(
      current.flatMap((item) => {
        if (item.id !== id) {
          return [item];
        }
        // The remainder is new occurrences: a new id, or the API would drop it
        // as a replay of the part it already took.
        return remaining > 0
          ? [{ ...item, count: remaining, id: newReportId(clock()) }]
          : [];
      })
    );
  };

  /**
   * Posts one waiting report. True when it was accepted and dropped from the queue;
   * false when the pass must stop (a retry is scheduled, or this intake is disposed).
   */
  const sendOne = async (next: QueuedReport): Promise<boolean> => {
    // Snapshot before the await: with the memory fallback `next` is the very
    // object a coalesced occurrence mutates, so reading it later would be wrong.
    const submitted = next.count;
    let outcome: { status: number; retryAfterMs: number | undefined };
    try {
      outcome = await post({ ...next });
    } catch {
      // No signal, a failed request or a timeout: keep it and retry after a backoff.
      if (!disposed) {
        scheduleRetry(undefined);
      }
      return false;
    }
    if (disposed) {
      return false;
    }
    if (
      outcome.status === 202 ||
      outcome.status === 404 ||
      outcome.status === 429 ||
      outcome.status >= 500
    ) {
      // Not forwarded (202), not there yet (404), busy or failing: keep it and
      // retry (Retry-After first).
      scheduleRetry(outcome.retryAfterMs);
      return false;
    }
    failures = 0;
    notBefore = 0;
    dropSubmitted(next.id, submitted);
    return true;
  };

  /**
   * Sends the queue oldest first. Stops at a failure, leaving the rest for the
   * retry timer; drops refused reports. Only the retry timer (`fromRetry`) may send
   * before `notBefore`.
   */
  const sendQueue = async (fromRetry = false): Promise<void> => {
    if (sending || disposed || navigator.onLine === false) {
      return;
    }
    if (!fromRetry && clock() < notBefore) {
      return;
    }
    sending = true;
    try {
      // At most one pass per waiting report: a write that does not stick can never loop.
      for (let pass = 0; pass <= QUEUE_LIMIT; pass++) {
        const next = readQueue().find(isFresh);
        if (!next) {
          writeQueue(readQueue().filter(isFresh));
          return;
        }
        if (!(await sendOne(next))) {
          return;
        }
      }
    } finally {
      sending = false;
    }
  };

  const flushPending = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    for (const report of pending.values()) {
      enqueue(report);
    }
    pending.clear();
    void sendQueue();
  };

  const capture = (area: string, error: unknown): void => {
    const cleanArea = areaOrOther(area);
    const errorClass = errorClassName(error);
    const key = `${cleanArea}|${errorClass}`;
    const existing = pending.get(key);
    if (existing && existing.count < QUEUE_LIMIT) {
      existing.count += 1;
    } else {
      if (existing) {
        enqueue(existing);
      }
      pending.set(key, {
        app: options.app,
        area: cleanArea,
        error_class: errorClass,
        occurred_at: new Date(clock()).toISOString(),
        count: 1,
        ...(options.release && RELEASE_RULE.test(options.release)
          ? { release: options.release }
          : {}),
      });
    }
    if (flushTimer === undefined) {
      flushTimer = setTimeout(flushPending, flushDelay);
    }
  };

  const onReport = (event: Event): void => {
    const detail = (event as CustomEvent<{ area?: unknown; name?: unknown }>)
      .detail;
    const area = typeof detail?.area === "string" ? detail.area : "other";
    const name = typeof detail?.name === "string" ? detail.name : "Unknown";
    capture(area, { name });
  };
  const onScriptError = (event: Event): void => {
    capture(
      "uncaught",
      (event as ErrorEvent).error ?? { name: "UncaughtError" }
    );
  };
  const onRejection = (event: Event): void => {
    capture("unhandled", (event as Event & { reason?: unknown }).reason);
  };
  const onHidden = (): void => {
    if (document.visibilityState === "hidden") {
      flushPending();
    }
  };
  const onOnline = (): void => {
    void sendQueue();
  };

  window.addEventListener(ERROR_REPORT_EVENT, onReport);
  window.addEventListener("error", onScriptError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onHidden);
  void sendQueue();

  return () => {
    disposed = true;
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
    }
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
    }
    window.removeEventListener(ERROR_REPORT_EVENT, onReport);
    window.removeEventListener("error", onScriptError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onHidden);
  };
}
