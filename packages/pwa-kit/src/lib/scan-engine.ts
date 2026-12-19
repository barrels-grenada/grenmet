import type { ScanQueue } from "./scan-queue";
import type { ScanTokenFormat } from "./scan-token";
import { createTokenVerifier } from "./scan-token";
import { cleanScan } from "./scan-value";

/**
 * The shared scanning decision (ADR-0076, amendment 2, #4001): a camera read
 * goes in, a typed result comes out, and a valid scan is queued for sending.
 * Camera reading stays in `barcode-camera`; this never touches the network.
 *
 * - valid: a genuine token for this job, not seen before. It is queued.
 * - already-seen: this device queued it before, or the job's list says it was
 *   used (`seenAt`). Never queued twice, never hidden.
 * - wrong-job: a genuine token that belongs to another job.
 * - unknown: not a signed token, a bad tag, or a code not on the list.
 * - queue-full: valid, but the queue is at its cap; nothing was saved.
 *
 * A result holds the ticket code and times only: no scanned text, no personal
 * data (ADR-0037). Never log or report a result's code.
 */
export type ScanResult =
  | {
      readonly kind: "valid";
      readonly code: string;
      readonly scannedAt: string;
    }
  | {
      readonly kind: "already-seen";
      readonly code: string;
      readonly scannedAt: string;
      readonly seenAt?: string;
    }
  | {
      readonly kind: "wrong-job";
      readonly code: string;
      readonly scannedAt: string;
    }
  | { readonly kind: "unknown"; readonly scannedAt: string }
  | {
      readonly kind: "queue-full";
      readonly code: string;
      readonly scannedAt: string;
    };

/** What the job's saved list knows about a code. */
export interface ListEntry {
  readonly jobId: string;
  /** When the list says it was already used, if it was. */
  readonly seenAt?: string | null;
}

export interface ScanEngine {
  scan: (raw: string) => Promise<ScanResult>;
}

export function createScanEngine(options: {
  format: ScanTokenFormat;
  jobId: string;
  key: Uint8Array;
  lookup: (code: string) => ListEntry | null | Promise<ListEntry | null>;
  now?: () => Date;
  queue: ScanQueue;
}): ScanEngine {
  const verify = createTokenVerifier(options.format, options.key);
  const now = options.now ?? (() => new Date());

  return {
    async scan(raw) {
      const scannedAt = now().toISOString();
      const unknown: ScanResult = { kind: "unknown", scannedAt };
      const cleaned = cleanScan(raw);
      if (!cleaned) {
        return unknown;
      }
      const checked = await verify(cleaned);
      if (!checked.ok) {
        return unknown;
      }
      const code = checked.code.toUpperCase();
      const entry = await options.lookup(code);
      if (!entry) {
        return unknown;
      }
      if (entry.jobId !== options.jobId) {
        return { kind: "wrong-job", code, scannedAt };
      }
      if (options.queue.has(code) || entry.seenAt) {
        return entry.seenAt
          ? { kind: "already-seen", code, scannedAt, seenAt: entry.seenAt }
          : { kind: "already-seen", code, scannedAt };
      }
      if (!options.queue.add({ code, scannedAt })) {
        return { kind: "queue-full", code, scannedAt };
      }
      return { kind: "valid", code, scannedAt };
    },
  };
}
