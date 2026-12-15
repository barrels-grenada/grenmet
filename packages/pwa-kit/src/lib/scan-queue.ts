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

function load(storage: ScanStorage, key: string): QueuedScan[] {
  try {
    const raw = storage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(isQueuedScan).slice(0, MAX_QUEUED_SCANS)
      : [];
  } catch {
    return [];
  }
}

export function createScanQueue(options: {
  jobId: string;
  newRef?: () => string;
  storage: ScanStorage;
}): ScanQueue {
  const key = `${KEY_PREFIX}${options.jobId}`;
  const newRef = options.newRef ?? (() => globalThis.crypto.randomUUID());
  let scans = load(options.storage, key);

  function persist(): void {
    try {
      options.storage.setItem(key, JSON.stringify(scans));
    } catch {
      // Memory still holds the scans for this page.
    }
  }

  return {
    add(scan) {
      if (scans.length >= MAX_QUEUED_SCANS) {
        return null;
      }
      const entry: QueuedScan = { ...scan, ref: newRef() };
      scans = [...scans, entry];
      persist();
      return entry;
    },
    has: (code) => scans.some((scan) => scan.code === code),
    isFull: () => scans.length >= MAX_QUEUED_SCANS,
    list: () => scans,
    remove(refs) {
      const gone = new Set(refs);
      scans = scans.filter((scan) => !gone.has(scan.ref));
      persist();
    },
  };
}
