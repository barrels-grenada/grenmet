/**
 * Scans waiting to be sent, kept in web storage so they survive a reload or a
 * closed tab (ADR-0076, amendment 2). One queue per scan job. An entry holds
 * the ticket code and the time only: no name, no raw scanned text. Storage
 * that throws (private mode, full) leaves the queue working in memory for this
 * page. At the cap the queue refuses a new scan instead of dropping an old one.
 */
export const MAX_QUEUED_SCANS = 5000;
const KEY_PREFIX = "pwa-kit.scans.";

export interface QueuedScan {
  readonly code: string;
  /** Idempotency key for sending; stable across reloads. */
  readonly ref: string;
  readonly scannedAt: string;
}

export interface ScanStorage {
  getItem: (key: string) => string | null;
  removeItem: (key: string) => void;
  setItem: (key: string, value: string) => void;
}

export interface ScanQueue {
  add: (scan: { code: string; scannedAt: string }) => QueuedScan | null;
  /**
   * Forgets every queued scan, in memory and in storage. Call it on sign-out
   * so the next person on a shared phone cannot see or send the last one's scans.
   */
  clear: () => void;
  has: (code: string) => boolean;
  isFull: () => boolean;
  list: () => readonly QueuedScan[];
  remove: (refs: readonly string[]) => void;
}

function isQueuedScan(value: unknown): value is QueuedScan {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { code, ref, scannedAt } = value as Record<string, unknown>;
  return (
    typeof code === "string" &&
    typeof ref === "string" &&
    typeof scannedAt === "string"
  );
}

/** Storage is the truth shared by every tab; null when it cannot be read. */
function load(storage: ScanStorage, key: string): QueuedScan[] | null {
  try {
    const raw = storage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(isQueuedScan).slice(0, MAX_QUEUED_SCANS)
      : [];
  } catch {
    return null;
  }
}

export function createScanQueue(options: {
  jobId: string;
  newRef?: () => string;
  storage: ScanStorage;
}): ScanQueue {
  const key = `${KEY_PREFIX}${options.jobId}`;
  const newRef = options.newRef ?? (() => globalThis.crypto.randomUUID());
  let scans = load(options.storage, key) ?? [];
  let unsaved = false;

  /**
   * Another tab may have added or removed scans since this one last looked, so
   * every read and write starts from storage. Unreadable storage keeps memory.
   */
  function refresh(): void {
    const stored = load(options.storage, key);
    if (stored === null) {
      return;
    }
    if (!unsaved) {
      scans = stored;
      return;
    }
    // A write failed earlier: scans only held in memory must not be lost.
    const known = new Set(stored.map((scan) => scan.ref));
    scans = [...stored, ...scans.filter((scan) => !known.has(scan.ref))];
  }

  function persist(): void {
    try {
      options.storage.setItem(key, JSON.stringify(scans));
      unsaved = false;
    } catch {
      unsaved = true;
      // Memory still holds the scans for this page.
    }
  }

  return {
    add(scan) {
      refresh();
      if (scans.length >= MAX_QUEUED_SCANS) {
        return null;
      }
      const entry: QueuedScan = { ...scan, ref: newRef() };
      scans = [...scans, entry];
      persist();
      return entry;
    },
    has(code) {
      refresh();
      return scans.some((scan) => scan.code === code);
    },
    isFull() {
      refresh();
      return scans.length >= MAX_QUEUED_SCANS;
    },
    list() {
      refresh();
      return scans;
    },
    clear() {
      scans = [];
      unsaved = false;
      try {
        options.storage.removeItem(key);
      } catch {
        // Memory is already empty.
      }
    },
    remove(refs) {
      refresh();
      const gone = new Set(refs);
      scans = scans.filter((scan) => !gone.has(scan.ref));
      persist();
    },
  };
}
